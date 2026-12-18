import { createHash } from "node:crypto";

const cents = (value) => Math.round(Number(value) * 100);

export function invoiceTotalCents(invoice) {
  const total = Number(invoice?.total_amount);
  return Number.isFinite(total) && total > 0 ? cents(total) : null;
}

export function activeInvoicePayments(db, invoiceId) {
  return (db.invoice_payments || []).filter((payment) =>
    payment.invoice_id === invoiceId && !payment.voided_at
  );
}

export function issuedInvoiceCreditNotes(db, invoiceId) {
  return (db.invoice_credit_notes || []).filter((note) =>
    note.invoice_id === invoiceId && note.status === "issued"
  );
}

export function settlementSummary(db, invoice) {
  const totalCents = invoiceTotalCents(invoice);
  if (totalCents === null) return null;
  const paidCents = activeInvoicePayments(db, invoice.id)
    .reduce((sum, payment) => sum + cents(payment.amount), 0);
  const creditedCents = issuedInvoiceCreditNotes(db, invoice.id)
    .reduce((sum, note) => sum + cents(note.amount), 0);
  const effectiveTotalCents = Math.max(0, totalCents - creditedCents);
  return {
    currency: "USD",
    total_amount: totalCents / 100,
    paid_amount: paidCents / 100,
    credited_amount: creditedCents / 100,
    effective_total_amount: effectiveTotalCents / 100,
    outstanding_amount: Math.max(0, effectiveTotalCents - paidCents) / 100,
    payment_count: activeInvoicePayments(db, invoice.id).length,
    credit_note_count: issuedInvoiceCreditNotes(db, invoice.id).length
  };
}

export function refreshSettlementStatus(db, invoice) {
  const summary = settlementSummary(db, invoice);
  if (!summary) return null;
  if (summary.paid_amount === 0) invoice.status = "sent";
  else if (summary.outstanding_amount === 0) invoice.status = "paid";
  else invoice.status = "partially_paid";
  return summary;
}

export function paymentRequestHash(invoiceId, actorId, body) {
  return createHash("sha256").update(JSON.stringify([
    "invoice.payment.v1",
    invoiceId,
    actorId,
    Number(body.amount),
    body.payment_method,
    body.reference.trim(),
    body.received_on,
    body.notes?.trim() || ""
  ])).digest("hex");
}

export function creditNoteRequestHash(invoiceId, actorId, body) {
  return createHash("sha256").update(JSON.stringify([
    "invoice.credit-note.v1",
    invoiceId,
    actorId,
    Number(body.amount),
    body.reason.trim()
  ])).digest("hex");
}

// ---------------------------------------------------------------------------
// Receipt allocation PREVIEW (read-only).
//
// ORAC records one invoice_payments row per invoice, and a receipt reference may
// be used only once among active payments. A single bank receipt that pays two
// invoices therefore cannot be recorded today. No cross-invoice receipt policy has
// been approved, so this function only computes what a split would do. It never
// writes, never audits and never touches the database it is given.
// ---------------------------------------------------------------------------
export const RECEIPT_ALLOCATION_POLICY = Object.freeze({
  approved: false,
  note: "No approved cross-invoice receipt policy. Preview only; see the decision note."
});

// Proposed (NOT implemented) model, returned with every preview so reviewers see one definition.
export const PROPOSED_RECEIPT_MODEL = Object.freeze({
  status: "proposal_requires_company_decision",
  payment_receipts: ["id", "reference", "client_id", "currency", "amount", "received_on", "recorded_by", "recorded_at", "voided_at", "voided_by", "void_reason"],
  payment_allocations: ["id", "receipt_id", "invoice_id", "amount", "payment_id", "allocated_by", "allocated_at", "reversed_at", "reversed_by", "reverse_reason"],
  invariants: [
    "sum(active allocations) <= receipt.amount",
    "unallocated = receipt.amount - sum(active allocations); it is held on the receipt and never creates a customer credit",
    "each allocation <= that invoice's outstanding balance, same client, same currency, invoice not voided",
    "each allocation projects one invoice_payments row (reference '<receipt reference>/A<n>') so settlementSummary stays unchanged",
    "reversing a receipt reverses every active allocation and its projected payment row in one write"
  ],
  audit_events: [
    "RECEIPT_RECORDED", "RECEIPT_ALLOCATED (one per invoice)", "INVOICE_PAYMENT_RECORDED (existing, per projected row)",
    "INVOICE_SETTLEMENT_UPDATED (existing, per invoice)", "RECEIPT_UNALLOCATED_BALANCE_HELD", "RECEIPT_ALLOCATION_REVERSED"
  ]
});

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const isMoney = (value) => typeof value === "number" && Number.isFinite(value) && value > 0 && Math.round(value * 100) / 100 === value;

function statusAfter(paidCents, outstandingCents) {
  if (paidCents === 0) return "sent";
  return outstandingCents === 0 ? "paid" : "partially_paid";
}

export function previewReceiptAllocation(db, input, { policy = RECEIPT_ALLOCATION_POLICY } = {}) {
  const blockers = [];
  const warnings = [];
  const block = (code, message, invoice_id = null) => blockers.push({ code, message, invoice_id });
  const body = input && typeof input === "object" ? input : {};
  const reference = typeof body.reference === "string" ? body.reference.trim() : "";
  const allocations = Array.isArray(body.allocations) ? body.allocations : [];

  if (!reference) block("RECEIPT_REFERENCE_REQUIRED", "A receipt reference is required.");
  if (!isMoney(body.amount)) block("RECEIPT_AMOUNT_INVALID", "The receipt amount must be a positive amount with at most two decimals.");
  if (!ISO_DATE.test(String(body.received_on || ""))) block("RECEIPT_DATE_INVALID", "received_on must be an ISO date (YYYY-MM-DD).");
  if (body.currency !== "USD") block("CURRENCY_MISMATCH", "Settlement is recorded in USD only. No conversion is attempted.");
  if (!allocations.length) block("ALLOCATIONS_REQUIRED", "List at least one invoice and amount.");

  const receiptCents = isMoney(body.amount) ? cents(body.amount) : 0;
  const seen = new Set();
  const lines = [];
  const clients = new Set();
  let allocatedCents = 0;

  for (const item of allocations) {
    const invoiceId = typeof item?.invoice_id === "string" ? item.invoice_id : "";
    if (seen.has(invoiceId)) { block("DUPLICATE_INVOICE_IN_SPLIT", "An invoice may appear once in a split.", invoiceId); continue; }
    seen.add(invoiceId);
    if (!isMoney(item?.amount)) { block("ALLOCATION_AMOUNT_INVALID", "Each allocation must be a positive amount with at most two decimals.", invoiceId); continue; }
    const invoice = (db.invoices || []).find((row) => row.id === invoiceId);
    if (!invoice) { block("INVOICE_NOT_FOUND", "Invoice not found.", invoiceId); continue; }
    if (String(invoice.status || "").toLowerCase() === "voided") { block("INVOICE_VOIDED", "A voided invoice cannot receive an allocation.", invoiceId); continue; }
    const summary = settlementSummary(db, invoice);
    if (!summary) { block("INVOICE_TOTAL_INVALID", "The invoice total is invalid.", invoiceId); continue; }
    if (invoice.client_id) clients.add(invoice.client_id);

    const applied = cents(item.amount);
    const paidBefore = cents(summary.paid_amount);
    const outstandingBefore = cents(summary.outstanding_amount);
    if (applied > outstandingBefore) block("ALLOCATION_EXCEEDS_OUTSTANDING", "The allocation is more than the invoice outstanding balance.", invoiceId);
    allocatedCents += applied;
    lines.push({
      invoice_id: invoice.id,
      invoice_number: invoice.invoice_number || invoice.id,
      applied_amount: applied / 100,
      before: { paid_amount: paidBefore / 100, outstanding_amount: outstandingBefore / 100, status: invoice.status },
      after: {
        paid_amount: (paidBefore + applied) / 100,
        outstanding_amount: Math.max(0, outstandingBefore - applied) / 100,
        status: statusAfter(paidBefore + applied, Math.max(0, outstandingBefore - applied))
      }
    });
  }

  if (clients.size > 1 || (body.client_id && [...clients].some((id) => id !== body.client_id))) {
    block("CLIENT_MISMATCH", "One receipt may only be split across invoices of one client.");
  }
  if (isMoney(body.amount) && allocatedCents > receiptCents) {
    block("ALLOCATIONS_EXCEED_RECEIPT", "The allocations add up to more than the receipt.");
  }
  if (reference && (db.invoice_payments || []).some((p) => !p.voided_at && String(p.reference || "").toLowerCase() === reference.toLowerCase())) {
    block("REFERENCE_ALREADY_RECORDED", "An active payment already uses this receipt reference. No second allocation would be made.");
  }
  if (lines.length > 1) {
    warnings.push({ code: "SPLIT_NOT_RECORDABLE_TODAY", message: "A receipt reference can be recorded once, so one receipt cannot be recorded against two invoices under the current model." });
  }
  const unallocatedCents = Math.max(0, receiptCents - allocatedCents);
  if (unallocatedCents > 0) {
    warnings.push({ code: "UNALLOCATED_BALANCE", message: "The unallocated amount would stay on the receipt. It is not a customer credit." });
  }

  const result = {
    mode: "read_only_preview",
    policy_status: policy.approved ? "approved" : "not_approved",
    writes: [],
    receipt: {
      reference, currency: body.currency ?? null, received_on: body.received_on ?? null,
      amount: receiptCents / 100, allocated_amount: allocatedCents / 100, unallocated_amount: unallocatedCents / 100
    },
    lines,
    blockers,
    warnings,
    proposed_model: PROPOSED_RECEIPT_MODEL,
    proposed_audit: lines.map((line) => ({ action: "RECEIPT_ALLOCATED", entity: "invoice", entity_id: line.invoice_id, amount: line.applied_amount }))
      .concat(unallocatedCents > 0 ? [{ action: "RECEIPT_UNALLOCATED_BALANCE_HELD", entity: "receipt", entity_id: reference, amount: unallocatedCents / 100 }] : []),
    note: policy.note
  };
  result.preview_hash = createHash("sha256").update(JSON.stringify([result.receipt, lines, blockers.map((b) => b.code)])).digest("hex");
  return result;
}
