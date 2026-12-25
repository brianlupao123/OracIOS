import { fromCents } from "./quoteCalculation.js";
import { humanizeTimestamp, formatMoneyCurrency } from "./pdfGenerator.js";
import { CONTROLLED_NOTE, companyBlockFromProfile, publicUserSummary } from "./wave2Documents.js";

const PAYMENT_METHOD_LABELS = Object.freeze({
  bank_transfer: "Bank Transfer",
  cash: "Cash",
  card: "Card",
  other: "Other"
});

const VOID_INVOICE_STATUSES = new Set(["void", "voided"]);
const DRAFT_INVOICE_STATUSES = new Set(["draft", "cancelled"]);

function toCents(value) {
  const num = Number(value);
  return Number.isFinite(num) ? Math.round(num * 100) : 0;
}

export function invoiceTotalCentsFromRecord(invoice) {
  if (!invoice) return 0;
  if (Number.isInteger(invoice.grand_total_cents)) return Math.max(0, invoice.grand_total_cents);
  return Math.max(0, toCents(invoice.total_amount));
}

function formatPaymentMethod(method) {
  const key = String(method || "").trim().toLowerCase();
  return PAYMENT_METHOD_LABELS[key] || (method ? String(method) : "Recorded");
}

function refField(val, fallback = "Not recorded") {
  return val ? { value: String(val), placeholder: false } : { value: fallback, placeholder: true };
}

function normalizeClientTax(client) {
  return client?.tax_number || client?.vat_number || client?.tin || null;
}

function summarizeClient(client) {
  if (!client) return null;
  return {
    id: client.id,
    name: client.name,
    account_code: client.account_code || client.customer_code || null,
    tax_number: normalizeClientTax(client)
  };
}

export function resolveInvoiceContext(db, invoiceId) {
  if (!invoiceId) return null;
  const legacy = (db.invoices || []).find((i) => i.id === invoiceId) || null;
  const v5 = !legacy ? ((db.v5_invoices || []).find((i) => i.id === invoiceId) || null) : null;
  const invoice = legacy || v5;
  if (!invoice) return null;

  const po = invoice.purchase_order_id
    ? (db.purchase_orders || []).find((p) => p.id === invoice.purchase_order_id) || null
    : null;
  const job = invoice.dispatch_card_id
    ? (db.dispatch_cards || []).find((d) => d.id === invoice.dispatch_card_id) || null
    : null;
  const quoteId = job?.quotation_id || invoice.quotation_id || po?.quotation_id || null;
  const quote = quoteId ? (db.quotes || []).find((q) => q.id === quoteId) || null : null;
  const clientId = quote?.client_id || po?.client_id || job?.client_id || invoice.client_id || null;
  const client = clientId ? (db.clients || []).find((c) => c.id === clientId) || null : null;
  const currency = String(invoice.currency || quote?.currency || "USD").trim().toUpperCase() || "USD";

  const totalCents = invoiceTotalCentsFromRecord(invoice);
  const activePayments = (db.invoice_payments || []).filter((p) => p.invoice_id === invoice.id && !p.voided_at);
  const issuedCredits = (db.invoice_credit_notes || []).filter((n) => n.invoice_id === invoice.id && n.status === "issued");
  const paidCents = activePayments.reduce((sum, p) => sum + toCents(p.amount), 0);
  const creditedCents = issuedCredits.reduce((sum, n) => sum + toCents(n.amount), 0);
  const effectiveTotalCents = Math.max(0, totalCents - creditedCents);
  const outstandingCents = Math.max(0, effectiveTotalCents - paidCents);

  return {
    invoice,
    po,
    job,
    quote,
    client,
    currency,
    totalCents,
    paidCents,
    creditedCents,
    effectiveTotalCents,
    outstandingCents,
    activePayments,
    issuedCredits
  };
}

function collectClientInvoices(db, clientId) {
  const seen = new Set();
  const contexts = [];
  for (const raw of [...(db.invoices || []), ...(db.v5_invoices || [])]) {
    if (!raw?.id || seen.has(raw.id)) continue;
    seen.add(raw.id);
    const ctx = resolveInvoiceContext(db, raw.id);
    if (ctx?.client?.id === clientId) contexts.push(ctx);
  }
  return contexts;
}

// ===========================================================================
// D11. CLIENT STATEMENT OF ACCOUNT
// ===========================================================================
export function buildClientStatementData(db, clientId) {
  const client = (db.clients || []).find((c) => c.id === clientId) || null;
  if (!client) return null;

  const contexts = collectClientInvoices(db, client.id);
  const voidedInvoices = [];
  const rawLedgerEvents = [];
  const currencyBuckets = new Map();

  const ensureBucket = (currency) => {
    if (!currencyBuckets.has(currency)) {
      currencyBuckets.set(currency, {
        currency,
        invoicedCents: 0,
        creditedCents: 0,
        paidCents: 0,
        outstandingCents: 0,
        invoice_count: 0,
        open_invoice_count: 0
      });
    }
    return currencyBuckets.get(currency);
  };

  let activeInvoiceCount = 0;
  let paymentCount = 0;
  let creditNoteCount = 0;

  for (const ctx of contexts) {
    const inv = ctx.invoice;
    const statusLower = String(inv.status || "").trim().toLowerCase();
    if (inv.is_draft === true || DRAFT_INVOICE_STATUSES.has(statusLower)) continue;

    const invNumber = inv.invoice_number || inv.id;
    const invDate = inv.issued_at || inv.invoice_date || inv.created_at || inv.generated_at || null;
    const poRef = ctx.po?.po_reference || null;

    if (VOID_INVOICE_STATUSES.has(statusLower)) {
      voidedInvoices.push({
        id: inv.id,
        invoice_number: invNumber,
        invoice_date: invDate,
        po_reference: poRef,
        currency: ctx.currency,
        original_amount: fromCents(ctx.totalCents),
        status: "voided"
      });
      continue;
    }

    activeInvoiceCount += 1;
    const bucket = ensureBucket(ctx.currency);
    bucket.invoicedCents += ctx.totalCents;
    bucket.creditedCents += ctx.creditedCents;
    bucket.paidCents += ctx.paidCents;
    bucket.outstandingCents += ctx.outstandingCents;
    bucket.invoice_count += 1;
    if (ctx.outstandingCents > 0) bucket.open_invoice_count += 1;

    rawLedgerEvents.push({
      sortDate: String(invDate || ""),
      sortOrder: 0,
      id: inv.id,
      date: invDate,
      entry_type: "Invoice",
      reference: invNumber,
      invoice_number: invNumber,
      po_reference: poRef,
      currency: ctx.currency,
      debitCents: ctx.totalCents,
      creditCents: 0,
      status: inv.status || "issued"
    });

    for (const note of ctx.issuedCredits) {
      creditNoteCount += 1;
      const cur = String(note.currency || ctx.currency).trim().toUpperCase() || ctx.currency;
      rawLedgerEvents.push({
        sortDate: String(note.issued_at || note.prepared_at || invDate || ""),
        sortOrder: 1,
        id: note.id,
        date: note.issued_at || note.prepared_at || null,
        entry_type: "Credit Note",
        // The client knows the credit note by its number, not the record id.
        reference: note.credit_note_number || note.id,
        invoice_number: invNumber,
        po_reference: poRef,
        currency: cur,
        debitCents: 0,
        creditCents: toCents(note.amount),
        status: "issued"
      });
    }

    for (const pay of ctx.activePayments) {
      paymentCount += 1;
      const cur = String(pay.currency || ctx.currency).trim().toUpperCase() || ctx.currency;
      rawLedgerEvents.push({
        sortDate: String(pay.received_on || pay.recorded_at || invDate || ""),
        sortOrder: 2,
        id: pay.id,
        date: pay.received_on || pay.recorded_at || null,
        entry_type: "Payment Receipt",
        reference: pay.reference || pay.id,
        invoice_number: invNumber,
        po_reference: poRef,
        currency: cur,
        debitCents: 0,
        creditCents: toCents(pay.amount),
        status: "recorded"
      });
    }
  }

  rawLedgerEvents.sort((a, b) =>
    a.currency.localeCompare(b.currency) ||
    a.sortDate.localeCompare(b.sortDate) ||
    a.sortOrder - b.sortOrder ||
    String(a.id).localeCompare(String(b.id))
  );

  const runningCentsByCurrency = new Map();
  const ledger = rawLedgerEvents.map((ev) => {
    const prev = runningCentsByCurrency.get(ev.currency) || 0;
    const next = prev + ev.debitCents - ev.creditCents;
    runningCentsByCurrency.set(ev.currency, next);
    return {
      id: ev.id,
      date: ev.date,
      entry_type: ev.entry_type,
      reference: ev.reference,
      invoice_number: ev.invoice_number,
      po_reference: ev.po_reference,
      currency: ev.currency,
      debit_amount: fromCents(ev.debitCents),
      credit_amount: fromCents(ev.creditCents),
      running_balance: fromCents(next),
      status: ev.status
    };
  });

  const totals_by_currency = [...currencyBuckets.values()]
    .sort((a, b) => a.currency.localeCompare(b.currency))
    .map((b) => ({
      currency: b.currency,
      invoiced_amount: fromCents(b.invoicedCents),
      credited_amount: fromCents(b.creditedCents),
      paid_amount: fromCents(b.paidCents),
      outstanding_balance: fromCents(b.outstandingCents),
      invoice_count: b.invoice_count,
      open_invoice_count: b.open_invoice_count
    }));

  const hasOutstanding = totals_by_currency.some((b) => toCents(b.outstanding_balance) > 0);
  const statement_status = activeInvoiceCount === 0
    ? (voidedInvoices.length > 0 ? "VOIDED ONLY" : "NO ACTIVITY")
    : (hasOutstanding ? "BALANCE DUE" : "SETTLED");

  const clientCode = client.account_code || client.customer_code || client.id;
  return {
    statement_number: `STMT-${clientCode}`,
    generated_at: new Date().toISOString(),
    statement_status,
    client: summarizeClient(client),
    summary: {
      active_invoice_count: activeInvoiceCount,
      voided_invoice_count: voidedInvoices.length,
      payment_count: paymentCount,
      credit_note_count: creditNoteCount
    },
    totals_by_currency,
    ledger,
    voided_invoices: voidedInvoices,
    company_profile: companyBlockFromProfile(db.company_profile)
  };
}

export function shapeClientStatementForClient(doc) {
  if (!doc) return null;
  return {
    statement_number: doc.statement_number,
    generated_at: doc.generated_at,
    statement_status: doc.statement_status,
    client: doc.client,
    summary: doc.summary,
    totals_by_currency: doc.totals_by_currency,
    ledger: doc.ledger,
    voided_invoices: doc.voided_invoices,
    company_profile: {
      name: doc.company_profile?.name,
      legalName: doc.company_profile?.legalName,
      paymentInstructions: doc.company_profile?.paymentInstructions || null,
      taxRegistration: doc.company_profile?.taxRegistration || null
    }
  };
}

export function buildClientStatementPdfModel(doc) {
  const company = doc.company_profile;
  const totalRows = doc.totals_by_currency.map((b) => [
    b.currency,
    String(b.invoice_count),
    String(b.open_invoice_count),
    formatMoneyCurrency(b.invoiced_amount, b.currency),
    formatMoneyCurrency(b.credited_amount, b.currency),
    formatMoneyCurrency(b.paid_amount, b.currency),
    formatMoneyCurrency(b.outstanding_balance, b.currency)
  ]);

  const ledgerRows = doc.ledger.map((ev) => [
    humanizeTimestamp(ev.date) || "Not recorded",
    ev.entry_type,
    ev.reference,
    ev.po_reference ? `${ev.invoice_number} / ${ev.po_reference}` : ev.invoice_number,
    ev.debit_amount > 0 ? formatMoneyCurrency(ev.debit_amount, ev.currency) : "-",
    ev.credit_amount > 0 ? formatMoneyCurrency(ev.credit_amount, ev.currency) : "-",
    formatMoneyCurrency(ev.running_balance, ev.currency)
  ]);

  const sections = [
    {
      type: "table",
      heading: "Account Summary by Currency",
      columns: [
        { label: "Currency", weight: 0.9 },
        { label: "Invoices", weight: 0.8, align: "right" },
        { label: "Open", weight: 0.7, align: "right" },
        { label: "Invoiced", weight: 1.2, align: "right" },
        { label: "Credited", weight: 1.2, align: "right" },
        { label: "Paid", weight: 1.2, align: "right" },
        { label: "Balance Due", weight: 1.3, align: "right" }
      ],
      rows: totalRows,
      emptyMessage: "No active issued invoices recorded for this client."
    },
    {
      type: "table",
      heading: "Chronological Statement Ledger",
      columns: [
        { label: "Date", weight: 1.4 },
        { label: "Type", weight: 1.1 },
        { label: "Reference", weight: 1.2 },
        { label: "Invoice / PO", weight: 1.6 },
        { label: "Charges", weight: 1.1, align: "right" },
        { label: "Credits", weight: 1.1, align: "right" },
        { label: "Balance", weight: 1.2, align: "right" }
      ],
      rows: ledgerRows,
      emptyMessage: "No issued statement transactions recorded."
    }
  ];

  if (doc.voided_invoices.length > 0) {
    sections.push({
      type: "table",
      heading: "Voided Invoices (Excluded from Balance)",
      columns: [
        { label: "Invoice Number", weight: 1.6 },
        { label: "Date", weight: 1.4 },
        { label: "PO Reference", weight: 1.4 },
        { label: "Currency", weight: 0.8 },
        { label: "Original Total", weight: 1.2, align: "right" },
        { label: "Status", weight: 0.9 }
      ],
      rows: doc.voided_invoices.map((v) => [
        v.invoice_number,
        humanizeTimestamp(v.invoice_date) || "Not recorded",
        v.po_reference || "Not recorded",
        v.currency,
        formatMoneyCurrency(v.original_amount, v.currency),
        "VOIDED"
      ])
    });
  }

  sections.push({
    type: "paragraph",
    heading: "Remittance & Payment Instructions",
    text: company?.paymentInstructions || "Not recorded in this system. Refer to Finance-approved payment instructions on issued invoices.",
    placeholder: !company?.paymentInstructions
  });

  return {
    documentType: "CLIENT_STATEMENT",
    documentTypeLabel: "Customer Statement of Account",
    documentNumber: doc.statement_number,
    status: doc.statement_status,
    company,
    generatedAtLabel: "Statement Date",
    generatedAt: humanizeTimestamp(doc.generated_at),
    controlledNote: CONTROLLED_NOTE,
    headerMeta: [
      {
        label: "Customer",
        value: doc.client ? `${doc.client.name}${doc.client.account_code ? ` · ${doc.client.account_code}` : ""}` : "Not recorded",
        placeholder: !doc.client
      },
      { label: "Client Tax ID", ...refField(doc.client?.tax_number) },
      { label: "Supplier Tax ID", ...refField(company?.taxRegistration, "Tax registration incomplete") },
      { label: "Active Invoices", value: String(doc.summary.active_invoice_count) },
      { label: "Payments Recorded", value: String(doc.summary.payment_count) },
      { label: "Credits Issued", value: String(doc.summary.credit_note_count) }
    ],
    sections
  };
}

// ===========================================================================
// D12. CUSTOMER RECEIPT AND PAYMENT ALLOCATION ADVICE
// ===========================================================================
function currencyCode(value) {
  const code = String(value ?? "").trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

// A stored payment belongs to exactly one invoice. Its bank reference can be
// reused after reversal, so never group receipts or reconstruct a bank deposit
// by reference. All balances are current, including later receipts and credits.
function allocationProblem(ctx, payment, currency) {
  if (!ctx) return "The linked invoice could not be verified.";
  const invoiceCurrency = currencyCode(ctx.invoice.currency || ctx.quote?.currency);
  const entries = [...ctx.activePayments, ...ctx.issuedCredits];
  if (!currency || !invoiceCurrency || invoiceCurrency !== currency ||
      entries.some((entry) => currencyCode(entry.currency) !== currency)) {
    return "Check the currency on the invoice, receipts and issued credits before using these balances.";
  }
  const amounts = [payment, ...entries];
  if (amounts.some(({ amount }) => !Number.isSafeInteger(toCents(amount)) ||
      toCents(amount) <= 0 || Number(amount) !== fromCents(toCents(amount))) ||
      !Number.isSafeInteger(ctx.totalCents) || ctx.totalCents <= 0 ||
      ctx.creditedCents + ctx.paidCents > ctx.totalCents) {
    return "Check the recorded amounts before using these balances.";
  }
  return null;
}

export function buildPaymentReceiptData(db, paymentId) {
  const matches = (db.invoice_payments || []).filter((p) => p.id === paymentId);
  if (!paymentId || matches.length !== 1) return null;

  const [payment] = matches;
  const ctx = resolveInvoiceContext(db, payment.invoice_id);
  // Conflicting ownership must not grant either client access to a receipt.
  if (ctx) {
    const owners = [ctx.invoice, ctx.po, ctx.job, ctx.quote].map((row) => row?.client_id).filter(Boolean);
    if (new Set(owners).size > 1) return null;
  }
  const currency = currencyCode(payment.currency);
  const amountCents = toCents(payment.amount);
  const isReversed = Boolean(payment.voided_at);
  const appliedCents = isReversed ? 0 : amountCents;
  const problem = allocationProblem(ctx, payment, currency);

  return {
    receipt_id: payment.id,
    receipt_number: String(payment.reference || "").trim() || payment.id,
    allocation_unavailable: problem,
    allocation: problem ? null : {
      invoice_id: ctx.invoice.id,
      invoice_number: ctx.invoice.invoice_number || ctx.invoice.id,
      currency,
      applied_amount: fromCents(appliedCents),
      // Only the amount on this row is known. A reversal creates no customer credit.
      unallocated_amount: isReversed ? null : fromCents(amountCents - appliedCents),
      other_active_receipts: fromCents(ctx.paidCents - appliedCents),
      balance_excluding_receipt: fromCents(ctx.outstandingCents + appliedCents),
      remaining_balance: fromCents(ctx.outstandingCents)
    },
    status: isReversed ? "REVERSED" : "RECORDED",
    is_reversed: isReversed,
    currency,
    amount: fromCents(amountCents),
    payment_method: payment.payment_method,
    payment_method_label: formatPaymentMethod(payment.payment_method),
    received_on: payment.received_on || null,
    recorded_at: payment.recorded_at || null,
    notes: payment.notes || null,
    voided_at: payment.voided_at || null,
    void_reason: payment.void_reason || null,
    recorded_by_user: publicUserSummary(db, payment.recorded_by),
    voided_by_user: payment.voided_by ? publicUserSummary(db, payment.voided_by) : null,
    client: summarizeClient(ctx?.client || null),
    invoice: ctx?.invoice ? {
      id: ctx.invoice.id,
      invoice_number: ctx.invoice.invoice_number || ctx.invoice.id,
      status: ctx.invoice.status || "sent",
      invoice_date: ctx.invoice.issued_at || ctx.invoice.invoice_date || ctx.invoice.created_at || null,
      currency: ctx.currency,
      total_amount: fromCents(ctx.totalCents)
    } : null,
    po: ctx?.po ? { id: ctx.po.id, po_reference: ctx.po.po_reference || ctx.po.id } : null,
    quote: ctx?.quote ? { id: ctx.quote.id, quote_number: ctx.quote.quote_number } : null,
    settlement: !problem ? {
      currency: ctx.currency,
      invoice_total: fromCents(ctx.totalCents),
      credited_amount: fromCents(ctx.creditedCents),
      paid_amount: fromCents(ctx.paidCents),
      outstanding_amount: fromCents(ctx.outstandingCents)
    } : null,
    company_profile: companyBlockFromProfile(db.company_profile)
  };
}

export function shapePaymentReceiptForClient(doc) {
  if (!doc) return null;
  return {
    receipt_id: doc.receipt_id,
    receipt_number: doc.receipt_number,
    allocation: doc.allocation,
    allocation_unavailable: doc.allocation_unavailable,
    status: doc.status,
    is_reversed: doc.is_reversed,
    currency: doc.currency,
    amount: doc.amount,
    payment_method: doc.payment_method,
    payment_method_label: doc.payment_method_label,
    received_on: doc.received_on,
    voided_at: doc.voided_at,
    client: doc.client,
    invoice: doc.invoice,
    po: doc.po,
    quote: doc.quote,
    settlement: doc.settlement,
    company_profile: {
      name: doc.company_profile?.name,
      legalName: doc.company_profile?.legalName,
      taxRegistration: doc.company_profile?.taxRegistration || null
    }
  };
}

export function buildPaymentReceiptPdfModel(doc, { clientSafe = false } = {}) {
  const company = doc.company_profile;
  const { allocation, settlement } = doc;
  const money = (value) => formatMoneyCurrency(value, doc.currency);
  const rows = allocation ? [
    ["Original Invoice Total", money(settlement.invoice_total)],
    ["Less issued credit notes", money(settlement.credited_amount)],
    ["Less other active receipts", money(allocation.other_active_receipts)],
    ["Balance excluding this receipt", money(allocation.balance_excluding_receipt)],
    [doc.is_reversed ? "This Payment Allocation (Reversed)" : "This Payment Allocation", money(allocation.applied_amount)]
  ] : [];

  const detailItems = [
    { label: "Receipt Reference", value: doc.receipt_number },
    { label: "Payment Method", value: doc.payment_method_label },
    { label: "Amount Recorded", value: doc.currency ? money(doc.amount) : "Currency missing" },
    { label: "Received Date", value: humanizeTimestamp(doc.received_on) || "Not recorded", placeholder: !doc.received_on },
    {
      label: clientSafe ? "Verified By" : "Recorded By",
      value: clientSafe ? "ORAC Finance" : (doc.recorded_by_user?.name || "Finance"),
      placeholder: false
    },
    { label: "Record ID", value: doc.receipt_id }
  ];
  if (allocation) {
    detailItems.push(
      { label: "Applied to Invoice", value: allocation.invoice_number },
      { label: "Unallocated", value: doc.is_reversed ? "N/A (reversed)" : money(allocation.unallocated_amount) }
    );
  }

  const sections = [
    { type: "keyvalue", heading: "Customer Receipt - Payment Allocation Advice", items: detailItems },
    allocation ? {
      type: "table",
      heading: "Current invoice balance",
      columns: [
        { label: "Allocation item", weight: 3.2 },
        { label: "Amount", weight: 1.5, align: "right" }
      ],
      rows,
      totalsRow: ["Remaining Invoice Balance", money(allocation.remaining_balance)]
    } : {
      type: "notice",
      tone: "warning",
      text: doc.allocation_unavailable
    }
  ];
  if (allocation && !doc.is_reversed) {
    sections.push({
      type: "paragraph",
      text: "Unallocated covers only this recorded receipt. ORAC does not track any separate on-account amount."
    });
  }

  if (!clientSafe && doc.notes) {
    sections.push({ type: "paragraph", heading: "Finance Receipt Notes", text: doc.notes });
  }
  if (doc.is_reversed) {
    sections.push({
      type: "notice",
      tone: "danger",
      text: !clientSafe && doc.void_reason
        ? `REVERSED PAYMENT RECEIPT: ${doc.void_reason}`
        : "REVERSED PAYMENT RECEIPT — excluded from active paid totals."
    });
  }

  return {
    documentType: "PAYMENT_RECEIPT",
    documentTypeLabel: "Customer Receipt",
    documentNumber: doc.receipt_number,
    status: doc.status,
    watermark: doc.is_reversed ? "REVERSED PAYMENT RECEIPT" : null,
    company,
    generatedAtLabel: "Generated",
    generatedAt: humanizeTimestamp(new Date().toISOString()),
    controlledNote: CONTROLLED_NOTE,
    headerMeta: [
      {
        label: "Customer",
        value: doc.client ? `${doc.client.name}${doc.client.account_code ? ` · ${doc.client.account_code}` : ""}` : "Not recorded",
        placeholder: !doc.client
      },
      { label: "Invoice Number", ...refField(doc.invoice?.invoice_number) },
      { label: "PO Reference", ...refField(doc.po?.po_reference, "Pending PO") },
      { label: "Quote Reference", ...refField(doc.quote?.quote_number) },
      { label: "Supplier Tax ID", ...refField(company?.taxRegistration, "Tax registration incomplete") },
      { label: "Invoice Status", ...refField(doc.invoice?.status) }
    ],
    sections
  };
}

// ===========================================================================
// D13. CREDIT NOTE PDF
// ===========================================================================
export function buildCreditNoteData(db, creditNoteId) {
  const note = (db.invoice_credit_notes || []).find((n) => n.id === creditNoteId) || null;
  if (!note) return null;

  const ctx = resolveInvoiceContext(db, note.invoice_id);
  const currency = String(note.currency || ctx?.currency || "USD").trim().toUpperCase() || "USD";
  const amountCents = toCents(note.amount);
  const isIssued = note.status === "issued";
  const isInvoiceVoided = Boolean(ctx?.invoice && VOID_INVOICE_STATUSES.has(String(ctx.invoice.status || "").toLowerCase()));

  const otherCreditsCents = ctx
    ? Math.max(0, ctx.creditedCents - (isIssued ? amountCents : 0))
    : 0;
  const projectedCreditsCents = otherCreditsCents + amountCents;
  const projectedEffectiveCents = ctx ? Math.max(0, ctx.totalCents - projectedCreditsCents) : 0;
  const projectedOutstandingCents = ctx ? Math.max(0, projectedEffectiveCents - ctx.paidCents) : 0;

  return {
    credit_note_id: note.id,
    credit_note_number: note.credit_note_number || note.id,
    status: isIssued ? "issued" : "prepared",
    is_issued: isIssued,
    currency,
    amount: fromCents(amountCents),
    reason: note.reason || null,
    prepared_at: note.prepared_at || null,
    issued_at: note.issued_at || null,
    prepared_by_user: publicUserSummary(db, note.prepared_by),
    issued_by_user: note.issued_by ? publicUserSummary(db, note.issued_by) : null,
    client: summarizeClient(ctx?.client || null),
    invoice: ctx?.invoice ? {
      id: ctx.invoice.id,
      invoice_number: ctx.invoice.invoice_number || ctx.invoice.id,
      status: ctx.invoice.status || "sent",
      is_voided: isInvoiceVoided,
      invoice_date: ctx.invoice.issued_at || ctx.invoice.invoice_date || ctx.invoice.created_at || null,
      currency: ctx.currency,
      total_amount: fromCents(ctx.totalCents)
    } : null,
    po: ctx?.po ? { id: ctx.po.id, po_reference: ctx.po.po_reference || ctx.po.id } : null,
    quote: ctx?.quote ? { id: ctx.quote.id, quote_number: ctx.quote.quote_number } : null,
    settlement: ctx ? {
      currency: ctx.currency,
      invoice_total: fromCents(ctx.totalCents),
      other_issued_credits: fromCents(otherCreditsCents),
      this_credit_amount: fromCents(amountCents),
      total_paid: fromCents(ctx.paidCents),
      remaining_outstanding: fromCents(isIssued ? ctx.outstandingCents : projectedOutstandingCents)
    } : null,
    company_profile: companyBlockFromProfile(db.company_profile)
  };
}

export function shapeCreditNoteForClient(doc) {
  if (!doc) return null;
  return {
    credit_note_id: doc.credit_note_id,
    credit_note_number: doc.credit_note_number,
    status: doc.status,
    is_issued: doc.is_issued,
    currency: doc.currency,
    amount: doc.amount,
    reason: doc.reason,
    issued_at: doc.issued_at,
    client: doc.client,
    invoice: doc.invoice,
    po: doc.po,
    quote: doc.quote,
    settlement: doc.settlement,
    company_profile: {
      name: doc.company_profile?.name,
      legalName: doc.company_profile?.legalName,
      taxRegistration: doc.company_profile?.taxRegistration || null
    }
  };
}

export function buildCreditNotePdfModel(doc, { clientSafe = false } = {}) {
  const company = doc.company_profile;
  const invCur = doc.settlement?.currency || doc.currency;
  const isVoidedInv = Boolean(doc.invoice?.is_voided);
  const rows = doc.settlement ? [
    ["Original Linked Invoice Total", formatMoneyCurrency(doc.settlement.invoice_total, invCur)],
    ["Other Issued Credit Notes", `-${formatMoneyCurrency(doc.settlement.other_issued_credits, invCur)}`],
    [`This Credit Note (${doc.is_issued ? "Issued" : "Pending Issue"})`, `-${formatMoneyCurrency(doc.settlement.this_credit_amount, doc.currency)}`],
    ["Active Payments Received on Invoice", `-${formatMoneyCurrency(doc.settlement.total_paid, invCur)}`]
  ] : [];

  const authItems = [
    { label: "Credit Note Ref", value: doc.credit_note_number },
    { label: "Credit Amount", value: `-${formatMoneyCurrency(doc.amount, doc.currency)}` },
    {
      label: clientSafe ? "Authorized At" : "Prepared At",
      value: humanizeTimestamp(clientSafe ? doc.issued_at : doc.prepared_at) || "Not recorded",
      placeholder: clientSafe ? !doc.issued_at : !doc.prepared_at
    },
    {
      label: "Issued At",
      value: humanizeTimestamp(doc.issued_at) || "Pending independent issue",
      placeholder: !doc.issued_at
    }
  ];

  if (!clientSafe) {
    authItems.push(
      { label: "Prepared By", value: doc.prepared_by_user?.name || "Finance", placeholder: !doc.prepared_by_user?.name },
      { label: "Issued By", value: doc.issued_by_user?.name || "Pending second approver", placeholder: !doc.issued_by_user?.name }
    );
  } else {
    authItems.push({ label: "Issuing Authority", value: "ORAC Finance (Two-Person Approved)" });
  }

  const sections = [
    { type: "keyvalue", heading: "Credit Note & Approval Authority", items: authItems },
    {
      type: "paragraph",
      heading: "Approved Adjustment Reason",
      text: doc.reason || "Not recorded.",
      placeholder: !doc.reason
    },
    {
      type: "table",
      heading: "Credit Allocation & Revised Invoice Balance",
      columns: [
        { label: "Description", weight: 3.3 },
        { label: `Amount (${invCur})`, weight: 1.5, align: "right" }
      ],
      rows,
      totalsRow: doc.settlement
        ? [doc.is_issued ? "Revised Outstanding Balance" : "Projected Balance Upon Issue", formatMoneyCurrency(doc.settlement.remaining_outstanding, invCur)]
        : null,
      emptyMessage: "Linked invoice settlement breakdown unavailable."
    },
    !doc.is_issued ? {
      type: "notice",
      tone: "warning",
      text: "DRAFT CREDIT NOTE - NOT ISSUED: Requires independent second-person issue before adjusting customer balances."
    } : null,
    isVoidedInv ? {
      type: "notice",
      tone: "danger",
      text: "LINKED INVOICE VOIDED"
    } : null
  ].filter(Boolean);

  return {
    documentType: "CREDIT_NOTE",
    documentTypeLabel: doc.is_issued ? "Credit Note" : "Credit Note Draft (Unissued)",
    documentNumber: doc.credit_note_number,
    status: doc.is_issued ? "ISSUED" : "PREPARED",
    watermark: !doc.is_issued ? "DRAFT CREDIT NOTE - NOT ISSUED" : (isVoidedInv ? "LINKED INVOICE VOIDED" : null),
    company,
    generatedAtLabel: "Generated",
    generatedAt: humanizeTimestamp(new Date().toISOString()),
    controlledNote: CONTROLLED_NOTE,
    headerMeta: [
      {
        label: "Customer",
        value: doc.client ? `${doc.client.name}${doc.client.account_code ? ` · ${doc.client.account_code}` : ""}` : "Not recorded",
        placeholder: !doc.client
      },
      { label: "Client Tax ID", ...refField(doc.client?.tax_number) },
      { label: "Supplier Tax ID", ...refField(company?.taxRegistration, "Tax registration incomplete") },
      { label: "Linked Invoice", ...refField(doc.invoice?.invoice_number) },
      { label: "PO Reference", ...refField(doc.po?.po_reference, "Pending PO") },
      { label: "Quote Reference", ...refField(doc.quote?.quote_number) }
    ],
    sections
  };
}
