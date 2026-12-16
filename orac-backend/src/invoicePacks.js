// Client invoice pack: the evidence for one Job Card that Sales sends to the client before Finance invoices in Pastel.
//
// Pastel stays the official invoice. ORAC does not price signed paper Timesheets (they carry no rates), so a pack
// holds the authority (quotation, PO and its amendments) and the proof (approved hours, materials, deliveries).
// Finance then records the number and totals of the invoice it issued in Pastel. Nothing here posts to Pastel.
// Pure rules, no req/res.
import { createHash } from "node:crypto";
import { isEligibleForDb } from "./timesheetEligibility.js";
import { isTimesheetV2 } from "./timesheetModel.js";
import { classifyOrderLines, collectVerifiedSupplyEvidence, orderHasRemainingUnbilledBalance } from "./invoiceEvidenceRules.js";
import { pendingKioskTimesheets } from "./timesheetReview.js";

export const PASTEL_SOURCE = "pastel";
export const PACK_STATUS = Object.freeze({
  READY_TO_INVOICE: "Approved_To_Invoice", INVOICE_RECORDED: "Invoice_Recorded", PAYMENT_APPROVED: "Payment_Approved", PAYMENT_QUERY: "Payment_Query", WITH_CLIENT: "With_Client", ACCEPTED: "Accepted", RETURNED: "Returned", REPLACED: "Replaced", INVOICED: "Invoiced"
});

const round = (value) => Math.round(Number(value || 0) * 100) / 100;
export const cents = (value) => Math.round(Number(value) * 100);
const isVoided = (record) => String(record?.status || "").toLowerCase() === "voided";
const byId = (items, id) => (id ? (items || []).find((item) => item.id === id) || null : null);

/** Client references often start with "PO" already, so the word is not repeated. */
export const poName = (reference) => (/^p\.?o\.?[\s#:/-]*\d|^p\.?o\.?[\s#:/-]+\w/i.test(String(reference || "")) ? String(reference) : `PO ${reference || "not recorded"}`);

export function quoteAndPo(db, job) {
  const quote = byId(db.quotes, job.quotation_id);
  const active = (db.purchase_orders || []).filter((po) => po.quotation_id === job.quotation_id && !["rejected", "cancelled"].includes(po.status));
  return { quote, po: active.find((po) => po.id === job.purchase_order_id) || active[0] || null };
}

/** An order for goods only can be invoiced again while some of what was ordered is still unbilled. */
export function hasMoreToBill(db, job) {
  const { quote, po } = quoteAndPo(db, job);
  return Boolean(quote) && !classifyOrderLines(db, quote).requiresServiceApproval && orderHasRemainingUnbilledBalance(db, quote, po, job);
}

/** The invoice that closes this Job Card, or null while it can still be invoiced. */
export const closingInvoice = (db, job) => (hasMoreToBill(db, job) ? null : activeInvoiceFor(db, job));

/** Any invoice already issued for this Job Card, whether ORAC or Pastel numbered it. A voided invoice does not count. */
export const activeInvoiceFor = (db, job) =>
  (db.invoices || []).find((invoice) => (invoice.dispatch_card_id === job.id || invoice.dispatch_card_ids?.includes(job.id)) && !isVoided(invoice)) ||
  (db.v5_invoices || []).find((invoice) => invoice.dispatch_card_id === job.id && !isVoided(invoice)) || null;

export const pendingAmendment = (db, poId) => (db.po_amendment_requests || []).find((item) => item.purchase_order_id === poId && item.status === "pending") || null;

/** What is left on the PO after the invoices already issued against it. The PO and the totals both include tax. */
export function remainingPoAmount(db, po) {
  const used = (db.invoices || []).filter((invoice) => invoice.purchase_order_id === po.id && !isVoided(invoice))
    .reduce((sum, invoice) => sum + cents(invoice.total_amount), 0);
  return (cents(po.po_amount) - used) / 100;
}

function timeRow(db, sheet) {
  const worker = byId(db.users, sheet.technician_id);
  const { normal = 0, ot_15 = 0, ot_20 = 0 } = sheet.hours_breakdown || { normal: sheet.hours };
  const number = (value) => (Number.isFinite(Number(value)) ? round(value) : 0);
  return {
    timesheet_id: sheet.id,
    work_date: sheet.work_date,
    worker: worker?.name || sheet.worker_name || "Not recorded",
    trade: sheet.worker_category || sheet.technician_trade || worker?.trade || null,
    work_done: sheet.activity || "",
    normal: number(normal), ot_15: number(ot_15), ot_20: number(ot_20), total: number(sheet.hours),
    paper_reference: sheet.paper_entry?.client_paper_reference || null,
    signed_by: sheet.client_acknowledgement?.signer_name || sheet.paper_entry?.signatory_name_on_paper || null,
    paper_file_id: sheet.paper_file_id || null
  };
}

/** Everything the pack would contain now. Same records in, same content out: the hash decides if a pack is out of date. */
export function buildPackContent(db, job) {
  const { quote, po } = quoteAndPo(db, job);
  const client = byId(db.clients, quote?.client_id || job.client_id);
  const site = byId(db.mine_sites, job.mine_site_id);
  const sheets = (db.field_worksheets || []).filter((item) => item.dispatch_card_id === job.id && isEligibleForDb(db, item));
  const time = sheets.map((sheet) => timeRow(db, sheet))
    .sort((a, b) => String(a.work_date).localeCompare(String(b.work_date)) || a.worker.localeCompare(b.worker) || a.timesheet_id.localeCompare(b.timesheet_id));
  const sum = (key) => round(time.reduce((total, row) => total + row[key], 0));
  const supply = quote ? collectVerifiedSupplyEvidence(db, quote, po, job) : { billableSupplyItems: [] };
  const materials = [
    ...sheets.flatMap((sheet) => (sheet.materials_used || []).map((item) => ({ from: "Timesheet", date: sheet.work_date, description: item.description, quantity: item.quantity, unit: item.unit || "" }))),
    ...(db.material_usage || []).filter((item) => item.dispatch_card_id === job.id).map((item) => ({ from: "Stores", date: null, description: item.description, quantity: item.quantity_used, unit: item.unit_of_measure || "" }))
  ];
  return {
    client: client ? { id: client.id, name: client.name } : null,
    site: site?.name || job.mine_site_name || null,
    job_card: { id: job.id, number: job.dispatch_number || job.id, title: job.title || quote?.title || null },
    quotation: quote ? { id: quote.id, number: quote.quote_number || quote.id, revision: quote.revision_number || quote.version || null } : null,
    purchase_order: po ? {
      id: po.id, reference: po.po_reference, amount: round(po.po_amount), currency: po.currency || quote?.currency || "USD", received_on: po.date_received || null,
      amendments: (db.po_amendments || []).filter((item) => item.purchase_order_id === po.id).map((item) => ({
        id: item.id, reference: item.po_reference || po.po_reference, previous_reference: item.previous_reference || null,
        previous_amount: round(item.previous_amount), new_amount: round(item.new_amount), approved_at: item.approved_at, reason: item.reason || null, document_file_id: item.document_file_id || null
      }))
    } : null,
    time, hours: { normal: sum("normal"), ot_15: sum("ot_15"), ot_20: sum("ot_20"), total: sum("total"), workers: new Set(sheets.map((sheet) => sheet.technician_id || sheet.worker_name)).size },
    materials,
    deliveries: (supply.billableSupplyItems || []).map((item) => ({
      quote_line_id: item.quote_line_id, delivery_id: item.delivery_id, description: item.description, quantity: item.quantity, unit: item.unit_of_measure || "", delivery_number: item.delivery_number || null, proof_of_delivery: item.proof_of_delivery_ref || null
    }))
  };
}

/** Build one quotation pack from explicitly selected Job Cards. All jobs must share one quotation and PO. */
export function buildMultiJobPackContent(db, jobs) {
  if (!Array.isArray(jobs) || !jobs.length) throw new Error("Select at least one Job Card.");
  const orderedJobs = [...jobs].sort((a, b) => String(a.dispatch_number || a.id).localeCompare(String(b.dispatch_number || b.id)));
  const entries = orderedJobs.map((job) => ({ job, content: buildPackContent(db, job) }));
  if (entries.length === 1) return entries[0].content;
  const first = entries[0].content;
  const quoteId = first.quotation?.id;
  const poId = first.purchase_order?.id;
  if (!quoteId || !poId || entries.some(({ content }) => content.quotation?.id !== quoteId || content.purchase_order?.id !== poId || content.client?.id !== first.client?.id)) {
    throw new Error("A combined invoice pack can contain only Job Cards for the same client, quotation and approved PO.");
  }
  const jobCards = entries.map(({ content }) => content.job_card);
  const selectedIds = new Set(orderedJobs.map((job) => job.id));
  const quoteJobs = (db.dispatch_cards || []).filter((job) => job.quotation_id === quoteId);
  const selectedAllQuoteJobs = quoteJobs.length === selectedIds.size && quoteJobs.every((job) => selectedIds.has(job.id));
  const time = entries.flatMap(({ job, content }) => content.time.map((row) => ({ ...row, dispatch_card_id: job.id, job_card_number: job.dispatch_number || job.id })))
    .sort((a, b) => String(a.work_date).localeCompare(String(b.work_date)) || a.worker.localeCompare(b.worker) || a.job_card_number.localeCompare(b.job_card_number) || a.timesheet_id.localeCompare(b.timesheet_id));
  const materials = entries.flatMap(({ job, content }) => content.materials.map((item) => ({ ...item, dispatch_card_id: job.id, job_card_number: job.dispatch_number || job.id })));
  const deliveryOwners = new Map();
  for (const record of [...(db.customer_deliveries || []), ...(db.delivery_notes || [])]) {
    if (record?.id) deliveryOwners.set(record.id, record.dispatch_card_id || null);
  }
  const deliveries = new Map();
  for (const { job, content } of entries) for (const item of content.deliveries) {
    const owner = deliveryOwners.get(item.delivery_id);
    if (owner && !selectedIds.has(owner)) continue;
    if (!owner && !selectedAllQuoteJobs) continue;
    const key = `${item.delivery_id || "unknown"}::${item.quote_line_id || "unknown"}`;
    if (!deliveries.has(key)) {
      const source = owner ? byId(db.dispatch_cards, owner) : null;
      deliveries.set(key, { ...item, ...(owner ? { dispatch_card_id: owner } : {}), job_card_number: source?.dispatch_number || source?.id || null });
    }
  }
  const sum = (key) => round(time.reduce((total, row) => total + Number(row[key] || 0), 0));
  return {
    ...first,
    site: [...new Set(entries.map(({ content }) => content.site).filter(Boolean))].length > 1 ? "Multiple sites; see each Job Card" : first.site,
    job_card: { id: orderedJobs[0].id, number: `${orderedJobs.length} Job Cards`, title: first.quotation?.number || null },
    job_cards: jobCards,
    time,
    hours: { normal: sum("normal"), ot_15: sum("ot_15"), ot_20: sum("ot_20"), total: sum("total"), workers: new Set(time.map((row) => row.worker)).size },
    materials,
    deliveries: [...deliveries.values()]
  };
}

export function packDispatchIds(pack) {
  return [...new Set([...(Array.isArray(pack?.dispatch_card_ids) ? pack.dispatch_card_ids : []), ...(pack?.dispatch_card_id ? [pack.dispatch_card_id] : [])])];
}

export function packJobs(db, pack) {
  const ids = packDispatchIds(pack);
  return ids.map((id) => byId(db.dispatch_cards, id)).filter(Boolean);
}

export const packHash = (content) => createHash("sha256").update(JSON.stringify(content)).digest("hex");

const WAITING = { Draft: "still a draft", Submitted: "waiting for the client", Client_Acknowledged: "waiting for the Supervisor", Returned_For_Correction: "returned for correction" };
const counted = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * Why the pack cannot go to the client yet, in plain words. Empty means it can.
 * A Job Card is locked once it is invoiced, so every Timesheet on it must be finished first.
 */
export function packProblems(db, job) {
  const { quote, po } = quoteAndPo(db, job);
  const problems = [];
  if (!quote) return [{ code: "QUOTATION_MISSING", message: "This Job Card has no quotation." }];
  const invoice = closingInvoice(db, job);
  if (invoice) return [{ code: "ALREADY_INVOICED", message: `This Job Card is already invoiced (${invoice.invoice_number}).` }];
  if (quote.v5_commercial_workflow) return [{ code: "V5_PATH", message: "This quotation uses the separate V5 invoice steps." }];
  if (quote.status !== "Field_Dispatch") problems.push({ code: "JOB_NOT_OPEN", message: "The quotation must have a verified PO and an open Job Card." });
  if (!po || po.status !== "verified" || !String(po.po_reference || "").trim() || !(Number(po.po_amount) > 0)) {
    problems.push({ code: "PO_NOT_VERIFIED", message: "The client's PO has not been verified." });
  } else {
    if (po.requires_amendment) problems.push({ code: "PO_AMENDMENT_REQUIRED", message: "The recorded work is more than the PO. Get an amended PO from the client." });
    if (pendingAmendment(db, po.id)) problems.push({ code: "PO_AMENDMENT_WAITING", message: "An amended PO is waiting for Finance to approve." });
  }
  const supply = collectVerifiedSupplyEvidence(db, quote, po, job);
  const sheets = (db.field_worksheets || []).filter((item) => item.dispatch_card_id === job.id && !item.superseded_by);
  if (supply.requiresServiceApproval && !sheets.some((item) => isEligibleForDb(db, item))) {
    problems.push({ code: "NO_APPROVED_TIME", message: "There are no approved Timesheets on this Job Card." });
  }
  for (const [status, words] of Object.entries(WAITING)) {
    const count = sheets.filter((item) => item.status === status).length;
    if (count) problems.push({ code: `TIMESHEETS_${status.toUpperCase()}`, message: `${counted(count, "Timesheet")} ${count === 1 ? "is" : "are"} ${words}.` });
  }
  const kiosk = pendingKioskTimesheets(db, job.id).length;
  if (kiosk) problems.push({ code: "KIOSK_REVIEW_PENDING", message: `${counted(kiosk, "kiosk entry").replace("entrys", "entries")} must be reviewed by the Supervisor.` });
  if (sheets.some((item) => !isTimesheetV2(item) && isEligibleForDb(db, item) && !(Number(item.hours) > 0))) {
    problems.push({ code: "TIMESHEET_WITHOUT_HOURS", message: "An approved Timesheet has no hours." });
  }
  if (supply.requiresSupplyDelivery && !(supply.billableTotalMicro > 0)) {
    problems.push({ code: "DELIVERY_NOT_VERIFIED", message: activeInvoiceFor(db, job) ? "The rest of this order has not been delivered and confirmed yet." : "The delivery has not been confirmed by the client." });
  }
  return problems;
}

/** The status people see. It follows the invoice, so a voided Pastel invoice opens the accepted pack again. */
export function packStatus(db, pack) {
  if (pack.status !== PACK_STATUS.ACCEPTED || !pack.invoice_id) return pack.status;
  const invoice = byId(db.invoices, pack.invoice_id);
  return invoice && !isVoided(invoice) ? PACK_STATUS.INVOICED : PACK_STATUS.ACCEPTED;
}

/** Where a Job Card stands and what happens next, for the Sales and Finance work list. */
export function packStage(db, job) {
  const { quote, po } = quoteAndPo(db, job);
  if (!quote || quote.v5_commercial_workflow || !["Field_Dispatch", "Invoiced"].includes(quote.status)) return null;
  const invoice = closingInvoice(db, job);
  const currentPack = (db.invoice_packs || []).filter(p => packDispatchIds(p).includes(job.id)).sort((a, b) => b.version - a.version)[0];
  if (currentPack?.status === PACK_STATUS.INVOICE_RECORDED) return { stage: currentPack.status, next: "Sales must send the invoice and signed Timesheets to the client." };
  if (currentPack?.invoice_authorisation?.source === "signed_paper" && currentPack.status === PACK_STATUS.WITH_CLIENT) return { stage: currentPack.status, next: "Waiting for the client to approve the invoice for payment." };
  if (currentPack?.status === PACK_STATUS.PAYMENT_QUERY) return { stage: currentPack.status, next: "Sales must review the client’s invoice query." };
  if (currentPack?.status === PACK_STATUS.PAYMENT_APPROVED) return { stage: currentPack.status, next: "Client approved the invoice for payment. Finance can track the receipt." };
  if (invoice) return { stage: "Invoiced", next: `Invoice ${invoice.invoice_number}` };
  if (po && pendingAmendment(db, po.id)) return { stage: "PO_Change_Waiting", next: "Finance must check the amended PO." };
  const latest = (db.invoice_packs || []).filter((pack) => packDispatchIds(pack).includes(job.id)).sort((a, b) => b.version - a.version)[0];
  const status = latest && packStatus(db, latest);
  const open = [PACK_STATUS.WITH_CLIENT, PACK_STATUS.ACCEPTED].includes(status);
  const problems = packProblems(db, job);
  if (problems.length) return { stage: "Not_Ready", next: `${problems[0].message}${problems.length > 1 ? ` ${problems.length - 1} more to fix.` : ""}` };
  if (open) {
    const jobs = packJobs(db, latest);
    const currentContent = jobs.length > 1 ? buildMultiJobPackContent(db, jobs) : buildPackContent(db, job);
    if (latest.content_hash !== packHash(currentContent)) return { stage: "Records_Changed", next: "Sales must send the updated pack." };
  }
  if (status === PACK_STATUS.READY_TO_INVOICE) return { stage: status, next: "Finance can issue the invoice in Pastel." };
  if (status === PACK_STATUS.INVOICE_RECORDED) return { stage: status, next: "Sales must send the invoice and signed Timesheets to the client." };
  if (status === PACK_STATUS.PAYMENT_QUERY) return { stage: status, next: "Sales must review the client invoice query." };
  if (status === PACK_STATUS.PAYMENT_APPROVED) return { stage: status, next: "Client approved the invoice for payment. Finance can track the receipt." };
  if (status === PACK_STATUS.WITH_CLIENT) return { stage: status, next: "Waiting for the client." };
  if (status === PACK_STATUS.ACCEPTED) return { stage: status, next: "Finance can invoice in Pastel and record the number." };
  if (status === PACK_STATUS.RETURNED) return { stage: status, next: `Client: ${latest.client_decision.comment}` };
  return { stage: "Ready_To_Send", next: "Sales can send the pack to the client." };
}

/** Checks the figures Finance typed from the Pastel invoice. Returns refusal text or null. */
export function pastelInvoiceProblem(db, { quote, po }, body, today) {
  const number = body.invoice_number.trim().toLowerCase();
  const taken = [...(db.invoices || []), ...(db.v5_invoices || [])].find((invoice) => !isVoided(invoice) && String(invoice.invoice_number || "").trim().toLowerCase() === number);
  if (taken) return `Invoice ${body.invoice_number} is already recorded in ORAC.`;
  if (body.invoice_date > today) return "The invoice date is in the future.";
  if (cents(body.net_amount) + cents(body.tax_amount) !== cents(body.total_amount)) return "The amount before tax plus the tax must equal the invoice total.";
  const currency = po.currency || quote.currency || "USD";
  if (body.currency !== currency) return `The PO is in ${currency}, but this invoice is in ${body.currency}.`;
  const remaining = remainingPoAmount(db, po);
  if (cents(body.total_amount) > cents(remaining)) {
    return `The invoice total is more than what is left on ${poName(po.po_reference)} (${currency} ${remaining.toFixed(2)}). Record the client's amended PO first.`;
  }
  return null;
}
