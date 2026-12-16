// Client invoice pack and the Sales-to-Finance handoff. Rules are in ../invoicePacks.js.
//   Sales    sends the evidence for a Job Card to the client, and records an amended PO the client issued.
//   Client   accepts the pack, or returns it with a reason. Sales then sends a corrected version.
//   Finance  approves an amended PO, issues the invoice in Pastel, then records its number and totals here.
// Receipts, credit notes and voids use the existing invoice records. Nothing here posts to Pastel.
import { hasPermission, requirePermission, roles } from "../permissions.js";
import { formatBusinessDate } from "../businessTimezone.js";
import { activeGrantFor } from "../dispatchCardGrants.js";
import { flag } from "../timesheetWorkflow.js";
import { isDispatchInSalesPortfolio, isPurchaseOrderInSalesPortfolio } from "./coreController.js";
import { generateControlledPdf } from "../pdfGenerator.js";
import { publicPaperFile, readPaperUpload, savePaperFile, paperFileContent } from "../paperFiles.js";
import { settlementSummary } from "../invoiceSettlement.js";
import { buildMimeMessage, normalizeEmail } from "../services/communicationTransportService.js";
import { invoicePackRecipientOptions, invoicePackEmailHistory, sendInvoicePackEmail as sendInvoicePackEmailService, resolveInvoicePackEmail, hasUnresolvedInvoicePackEmail } from "../services/invoicePackEmailService.js";
import { holdsType } from "../fileContent.js";
import { clientPackPdfModel } from "../invoicePackPdf.js";
import {
  PACK_STATUS, PASTEL_SOURCE, activeInvoiceFor, buildPackContent, buildMultiJobPackContent, packDispatchIds, packJobs, cents, closingInvoice, hasMoreToBill, packHash, packProblems, packStatus, packStage, pastelInvoiceProblem, poName,
  pendingAmendment, quoteAndPo, remainingPoAmount
} from "../invoicePacks.js";

const refuse = (res, status, code, message, extra = {}) => res.status(status).json({ success: false, code, message, ...extra });
const actorOf = (req) => req.db.users.find((user) => user.id === req.user.id);
const nameOf = (db, id) => (db.users || []).find((user) => user.id === id)?.name || null;
const packsFor = (db, jobId) => (db.invoice_packs || []).filter((pack) => packDispatchIds(pack).includes(jobId)).sort((a, b) => b.version - a.version);
const sameIds = (left, right) => left.length === right.length && left.every((id, index) => id === right[index]);
const sortedJobIds = (jobs) => jobs.map((job) => job.id).sort();

function selectedQuoteJobs(req, res, actor, anchor, currentPack = null, requestedIds = null) {
  const quoteJobs = req.db.dispatch_cards.filter((job) => job.quotation_id === anchor.quotation_id &&
    (actor.role !== roles.SALES || isDispatchInSalesPortfolio(job, actor, req.db)));
  const lockedIds = currentPack ? packDispatchIds(currentPack).sort() : null;
  const raw = requestedIds || (typeof req.query.job_ids === "string" ? req.query.job_ids.split(",").filter(Boolean) : null);
  const ids = raw?.length ? [...new Set(raw)] : lockedIds || [anchor.id];
  if (ids.length > 20 || !ids.includes(anchor.id) || ids.length !== (raw?.length || ids.length)) {
    refuse(res, 400, "JOB_SELECTION_INVALID", "Select up to 20 different Job Cards from this quotation, including the Job Card you opened.");
    return null;
  }
  if (lockedIds && !sameIds([...ids].sort(), lockedIds)) {
    refuse(res, 409, "JOB_SELECTION_LOCKED", "This invoice pack has already started. Keep the same Job Cards while it is being reviewed.");
    return null;
  }
  const jobs = ids.map((id) => quoteJobs.find((job) => job.id === id));
  if (jobs.some((job) => !job)) {
    refuse(res, 404, "JOB_CARD_NOT_FOUND", "One or more selected Job Cards are not available in your quotation list.");
    return null;
  }
  const base = quoteAndPo(req.db, jobs[0]);
  if (jobs.some((item) => quoteAndPo(req.db, item).po?.id !== base.po?.id || item.client_id && item.client_id !== base.quote?.client_id)) {
    refuse(res, 409, "MIXED_JOB_SCOPE", "One invoice can include Job Cards only when they use the same verified PO and client.");
    return null;
  }
  return jobs.sort((a, b) => String(a.dispatch_number || a.id).localeCompare(String(b.dispatch_number || b.id)));
}

function jobsForPackContent(db, content) {
  return (content?.job_cards || [content?.job_card]).map((row) => db.dispatch_cards.find((job) => job.id === row?.id)).filter(Boolean);
}

function multiJobProblems(db, jobs) {
  if (!jobs.length) return [{ code: "JOB_CARD_REQUIRED", message: "Select at least one Job Card." }];
  const base = quoteAndPo(db, jobs[0]);
  if (!base.quote || !base.po) return [{ code: "PURCHASE_ORDER_REQUIRED", message: "The quotation needs one verified client PO before it can be invoiced." }];
  if (jobs.some((job) => job.quotation_id !== base.quote.id || quoteAndPo(db, job).po?.id !== base.po.id || job.client_id && job.client_id !== base.quote.client_id)) {
    return [{ code: "MIXED_JOB_SCOPE", message: "One invoice can include Job Cards only when they belong to the same client, quotation and verified PO." }];
  }
  const problems = jobs.flatMap((job) => packProblems(db, job));
  if (jobs.length > 1 && buildMultiJobPackContent(db, jobs).deliveries.some((item) => !item.dispatch_card_id)) {
    problems.push({ code: "DELIVERY_JOB_UNATTRIBUTED", message: "Link each delivery to its Job Card before combining these Jobs on one invoice." });
  }
  const ids = sortedJobIds(jobs);
  const intersecting = (db.invoice_packs || []).filter((pack) => packDispatchIds(pack).some((id) => ids.includes(id)));
  if (intersecting.length && !intersecting.every((pack) => sameIds(packDispatchIds(pack).sort(), ids))) {
    problems.push({ code: "JOB_PACK_ALREADY_STARTED", message: "A selected Job Card already belongs to a different invoice pack. Finish that pack first." });
  }

  return [...new Map(problems.map((item) => [item.code + item.message, item])).values()];
}

function contentForPack(db, pack, fallbackJob = null) {
  const jobs = packJobs(db, pack);
  if (jobs.length > 1) return buildMultiJobPackContent(db, jobs);
  return jobs.length === 1 ? buildPackContent(db, jobs[0]) : (fallbackJob ? buildPackContent(db, fallbackJob) : null);
}

function readableJob(req, res, permission) {
  const actor = actorOf(req);
  requirePermission(actor, permission);
  const job = req.db.dispatch_cards.find((item) => item.id === req.params.id);
  if (!job || (actor.role === roles.SALES && !isDispatchInSalesPortfolio(job, actor, req.db))) {
    refuse(res, 404, "JOB_CARD_NOT_FOUND", "Job Card not found.");
    return null;
  }
  return { actor, job };
}

const packInvoice = (db, pack) => (db.invoices || []).find((item) => item.id === pack.invoice_id && String(item.status).toLowerCase() !== "voided") || null;
const isOpen = (db, pack) => [PACK_STATUS.WITH_CLIENT, PACK_STATUS.ACCEPTED, PACK_STATUS.READY_TO_INVOICE, PACK_STATUS.INVOICE_RECORDED, PACK_STATUS.PAYMENT_APPROVED].includes(packStatus(db, pack));

// Signed paper authorises invoicing. Payment approval is a separate client decision.
function hasSignedPaperApproval(db, content) {
  return Boolean(content.client && content.time.length && content.time.every(row => row.signed_by && row.paper_file_id
    && (db.paper_files || []).some(file => file.id === row.paper_file_id && file.client_id === content.client.id && !file.purpose)));
}

function staffPack(db, pack) {
  return {
    id: pack.id, reference: pack.reference, version: pack.version, status: packStatus(db, pack), dispatch_card_ids: packDispatchIds(pack), note: pack.note, content: pack.content,
    sent_by: nameOf(db, pack.sent_by), sent_at: pack.sent_at, delivery_record: pack.delivery_record || null, client_decision: pack.client_decision || null,
    invoice: invoiceView(db, packInvoice(db, pack))
  };
}

function invoiceView(db, invoice) {
  if (!invoice) return null;
  return {
    id: invoice.id, invoice_number: invoice.invoice_number, source: invoice.source || "orac", status: invoice.status, currency: invoice.currency || "USD",
    dispatch_card_ids: packDispatchIds(invoice),
    invoice_date: invoice.invoice_date || invoice.generated_at || null, net_amount: invoice.net_amount ?? null, tax_amount: invoice.tax_amount ?? null,
    total_amount: invoice.total_amount ?? null, file_id: invoice.invoice_file_id || null, settlement: settlementSummary(db, invoice)
  };
}

const requestView = (db, item) => item && ({
  id: item.id, status: item.status, po_reference: item.po_reference, new_amount: item.new_amount, previous_amount: item.previous_amount, previous_reference: item.previous_reference,
  received_on: item.received_on, reason: item.reason, document_file_id: item.document_file_id, recorded_by: nameOf(db, item.recorded_by), recorded_at: item.recorded_at,
  decision_note: item.decision_note || null
});

// GET /invoice-packs  One line per Job Card that can be invoiced, with its next step.
export function listInvoicePackWork(req, res) {
  const actor = actorOf(req);
  requirePermission(actor, "viewInvoiceReadiness");
  const { db } = req;
  // Each Job Card needs only its own Timesheets. Sorting them out once keeps the list quick after years of records.
  const sheetsByJob = new Map();
  for (const sheet of db.field_worksheets || []) {
    if (!sheetsByJob.has(sheet.dispatch_card_id)) sheetsByJob.set(sheet.dispatch_card_id, []);
    sheetsByJob.get(sheet.dispatch_card_id).push(sheet);
  }
  const rows = [];
  for (const job of db.dispatch_cards) {
    if (actor.role === roles.SALES && !isDispatchInSalesPortfolio(job, actor, db)) continue;
    const stage = packStage({ ...db, field_worksheets: sheetsByJob.get(job.id) || [] }, job);
    if (!stage) continue;
    const { quote, po } = quoteAndPo(db, job);
    rows.push({
      id: job.id, dispatch_number: job.dispatch_number || job.id, client: (db.clients || []).find((item) => item.id === quote.client_id)?.name || null,
      quote_number: quote.quote_number || quote.id, po_reference: po?.po_reference || null, ...stage
    });
  }
  return res.json({ success: true, data: rows });
}

// GET /dispatch_cards/:id/invoice-pack
export function getInvoicePack(req, res) {
  const found = readableJob(req, res, "viewInvoiceReadiness");
  if (!found) return undefined;
  const { actor, job } = found;
  const { db } = req;
  const [anchorLatest] = packsFor(db, job.id);
  const jobs = selectedQuoteJobs(req, res, actor, job, anchorLatest);
  if (!jobs) return undefined;
  const { po } = quoteAndPo(db, job);
  const content = jobs.length === 1 ? buildPackContent(db, job) : buildMultiJobPackContent(db, jobs);
  const ids = sortedJobIds(jobs);
  const packs = (db.invoice_packs || []).filter((pack) => sameIds(packDispatchIds(pack).sort(), ids)).sort((a, b) => b.version - a.version);
  const latest = packs[0] || null;
  const problems = multiJobProblems(db, jobs);
  const open = Boolean(latest) && isOpen(db, latest);
  const changed = open && latest.content_hash !== packHash(content);
  const closed = jobs.some((source) => Boolean(closingInvoice(db, source)));
  const waiting = po ? pendingAmendment(db, po.id) : null;
  const may = (permission) => hasPermission(actor, permission);
  const anchorPo = quoteAndPo(db, job).po;
  const jobOptions = db.dispatch_cards.filter((item) => item.quotation_id === job.quotation_id &&
    (actor.role !== roles.SALES || isDispatchInSalesPortfolio(item, actor, db))).map((item) => {
      const optionProblems = multiJobProblems(db, [item]);
      const itemPo = quoteAndPo(db, item).po;
      if (itemPo?.id !== anchorPo?.id && !optionProblems.some((problem) => problem.code === "MIXED_JOB_SCOPE")) {
        optionProblems.unshift({ code: "MIXED_JOB_SCOPE", message: "This Job Card uses a different approved PO." });
      }
      return { id: item.id, number: item.dispatch_number || item.id, selected: ids.includes(item.id), can_select: ids.includes(item.id) || optionProblems.length === 0,
        reason: optionProblems[0]?.message || null };
    });
  return res.json({
    success: true,
    data: {
      content, problems, changed, selected_job_ids: ids, job_options: jobOptions,
      invoice_email: may("sendInvoicePack") && latest ? invoicePackRecipientOptions(db, latest) : null,
      email_history: may("sendInvoicePack") && latest ? invoicePackEmailHistory(db, latest.id) : [],
      packs: packs.map((pack) => staffPack(db, pack)),
      remaining_po_amount: po ? remainingPoAmount(db, po) : null,
      amendment_request: requestView(db, waiting),
      invoice: invoiceView(db, activeInvoiceFor(db, job)),
      can: {
        send: may("sendInvoicePack") && !problems.length && (!open || changed || latest?.status === PACK_STATUS.RETURNED),
        prepare_signed_paper: may("sendInvoicePack") && !problems.length && hasSignedPaperApproval(db, content) && (!open || changed),
        record_reply: may("sendInvoicePack") && [PACK_STATUS.WITH_CLIENT, PACK_STATUS.PAYMENT_QUERY].includes(latest?.status) && latest?.invoice_authorisation?.source === "signed_paper" && Boolean(latest.delivery_record && packInvoice(db, latest)) && !changed,
        record_sent: may("sendInvoicePack") && latest?.status === PACK_STATUS.INVOICE_RECORDED && !changed && Boolean(packInvoice(db, latest)?.invoice_file_id),
        record_amended_po: may("recordClientPoAmendment") && po?.status === "verified" && !waiting && !closed,
        decide_amended_po: may("approveAmendment") && Boolean(waiting) && waiting.recorded_by !== actor.id && po.verified_by !== actor.id,
        record_invoice: may("recordPastelInvoice") && open && [PACK_STATUS.ACCEPTED, PACK_STATUS.READY_TO_INVOICE].includes(latest.status) && latest.sent_by !== actor.id && !changed && !problems.length
      }
    }
  });
}

// POST /dispatch_cards/:id/invoice-pack  Sends the pack to the client. A changed or returned pack becomes a new version.
export function sendInvoicePack(req, res) {
  const found = readableJob(req, res, "sendInvoicePack");
  if (!found) return undefined;
  const { actor, job } = found;
  const { db, store } = req;
  const [anchorLatest] = packsFor(db, job.id);
  const jobs = selectedQuoteJobs(req, res, actor, job, anchorLatest, req.body.selected_job_ids || null);
  if (!jobs) return undefined;
  const selectedIds = sortedJobIds(jobs);
  const repeated = (db.invoice_packs || []).find((pack) => sameIds(packDispatchIds(pack).sort(), selectedIds) && pack.client_request_id === req.body.client_request_id && pack.sent_by === actor.id);
  if (repeated) return res.json({ success: true, data: staffPack(db, repeated), idempotent_replay: true });
  const problems = multiJobProblems(db, jobs);
  if (problems.length) return refuse(res, 409, "PACK_NOT_READY", "This pack cannot be sent yet.", { problems });
  const content = jobs.length === 1 ? buildPackContent(db, job) : buildMultiJobPackContent(db, jobs);
  if (!content.client) return refuse(res, 409, "PACK_NOT_READY", "This Job Card has no client.");
  const signedApproval = req.body.signed_paper_authorisation === true;
  if (signedApproval && !hasSignedPaperApproval(db, content)) {
    return refuse(res, 422, "SIGNED_PAPER_REQUIRED", "Every Timesheet needs its client's signed paper before this approval can be recorded.");
  }
  const hash = packHash(content);
  const [latest] = (db.invoice_packs || []).filter((pack) => sameIds(packDispatchIds(pack).sort(), selectedIds)).sort((a, b) => b.version - a.version);
  const open = Boolean(latest) && isOpen(db, latest);
  if (open && latest.content_hash === hash) {
    return refuse(res, 409, "PACK_ALREADY_SENT", latest.status === PACK_STATUS.ACCEPTED ? "The client has already accepted this pack." : "This pack is already with the client.");
  }
  const now = new Date().toISOString();
  const version = (latest?.version || 0) + 1;
  const pack = {
    id: store.id("ipack"), reference: `${jobs.length === 1 ? content.job_card.number : content.quotation.number + "-" + jobs.length + "J"}-P${version}`, version, status: PACK_STATUS.WITH_CLIENT,
    dispatch_card_id: job.id, dispatch_card_ids: selectedIds, quotation_id: job.quotation_id, purchase_order_id: content.purchase_order.id, client_id: content.client.id,
    content, content_hash: hash, note: req.body.note || "", sent_by: actor.id, sent_at: now, client_request_id: req.body.client_request_id,
    invoice_authorisation: signedApproval ? { source: "signed_paper", recorded_by: actor.id, recorded_at: now } : null,
    client_decision: null, invoice_id: null
  };
  // A returned pack keeps its own status and reason. An open one is replaced, so the client answers only the latest.
  if (open) {
    const before = { ...latest };
    latest.status = PACK_STATUS.REPLACED;
    latest.replaced_by = pack.id;
    store.audit(db, actor, "invoice_pack", latest.id, "INVOICE_PACK_REPLACED", summaryOf(before), summaryOf(latest));
  }
  if (signedApproval) pack.status = PACK_STATUS.READY_TO_INVOICE;
  db.invoice_packs.push(pack);
  store.audit(db, actor, "invoice_pack", pack.id, signedApproval ? "SIGNED_PAPER_APPROVAL_RECORDED" : "INVOICE_PACK_SENT", null, summaryOf(pack));
  return res.status(201).json({ success: true, data: staffPack(db, pack) });
}

// The audit trail keeps what was decided and the content hash. The content itself stays on the pack.
function summaryOf(pack) {
  const { content, ...rest } = pack;
  return { ...rest, hours: content.hours.total, timesheets: content.time.length };
}

// ---- Client ----
const clientPack = (db, pack) => {
  const { client_decision: decision } = pack;
  const invoice = packInvoice(db, pack);
  return {
    id: pack.id, reference: pack.reference, version: pack.version, status: packStatus(db, pack), note: pack.note, sent_at: pack.sent_at, content: pack.content,
    client_decision: decision && { decision: decision.decision, signer_name: decision.signer_name, source: decision.source, comment: decision.comment, decided_at: decision.decided_at },
    invoice: invoice ? { invoice_number: invoice.invoice_number, invoice_date: invoice.invoice_date, total_amount: invoice.total_amount, currency: invoice.currency, file_id: invoice.invoice_file_id || null } : null
  };
};

function canAccessClientPack(db, actor, pack) {
  if (pack?.invoice_authorisation?.source === "signed_paper" && [PACK_STATUS.READY_TO_INVOICE, PACK_STATUS.INVOICE_RECORDED].includes(pack.status)) return false;
  const dispatchIds = packDispatchIds(pack);
  return Boolean(actor?.client_id && pack && pack.client_id === actor.client_id
    && (!flag("BATCH_C") || (dispatchIds.length > 0 && dispatchIds.every((id) => activeGrantFor(db, actor.id, id)))));
}

function clientActor(req) {
  const actor = actorOf(req);
  requirePermission(actor, "decideInvoicePack");
  if (!actor.client_id) throw Object.assign(new Error("This account is not linked to a client."), { status: 403 });
  return actor;
}

// GET /client/invoice-packs
export function listClientInvoicePacks(req, res) {
  const actor = clientActor(req);
  const packs = (req.db.invoice_packs || []).filter((pack) => canAccessClientPack(req.db, actor, pack) && pack.status !== PACK_STATUS.REPLACED);
  return res.json({ success: true, data: packs.sort((a, b) => b.sent_at.localeCompare(a.sent_at)).map((pack) => clientPack(req.db, pack)) });
}

// POST /client/invoice-packs/:id/decision
export function decideInvoicePack(req, res) {
  const actor = clientActor(req);
  const { db, store, body } = req;
  const pack = (db.invoice_packs || []).find((item) => item.id === req.params.id && canAccessClientPack(db, actor, item));
  if (!pack) return refuse(res, 404, "PACK_NOT_FOUND", "Invoice pack not found.");
  if (pack.status !== PACK_STATUS.WITH_CLIENT) {
    if (pack.client_decision?.decision === body.decision && pack.client_decision.decided_by === actor.id) return res.json({ success: true, data: clientPack(db, pack), idempotent_replay: true });
    return refuse(res, 409, "PACK_CLOSED", pack.status === PACK_STATUS.REPLACED ? "ORAC sent a newer version of this pack. Open the latest one." : "This pack has already been answered.");
  }
  const content = contentForPack(db, pack);
  if (body.decision === "accept" && (!content || packHash(content) !== pack.content_hash)) {
    return refuse(res, 409, "PACK_CHANGED", "The records behind this pack changed after it was sent. ORAC must send the updated pack.");
  }
  const before = summaryOf(pack);
  pack.status = body.decision === "accept" ? (pack.invoice_authorisation?.source === "signed_paper" ? PACK_STATUS.PAYMENT_APPROVED : PACK_STATUS.ACCEPTED) : PACK_STATUS.RETURNED;
  pack.client_decision = { decision: body.decision, signer_name: body.signer_name, signer_role: body.signer_role, comment: body.comment || "", decided_by: actor.id, decided_at: new Date().toISOString() };
  store.audit(db, actor, "invoice_pack", pack.id, body.decision === "accept" ? "INVOICE_PACK_ACCEPTED" : "INVOICE_PACK_RETURNED", before, summaryOf(pack));
  return res.json({ success: true, data: clientPack(db, pack) });
}

// Sales records the external delivery of the invoice and signed sheets. No email is sent here.
export function recordInvoiceSent(req, res) {
  const actor = actorOf(req);
  requirePermission(actor, "sendInvoicePack");
  const { db, store } = req;
  const pack = (db.invoice_packs || []).find(item => item.id === req.params.id);
  const jobs = packJobs(db, pack);
  const job = jobs[0] || null;
  if (!job || jobs.length !== packDispatchIds(pack).length || (actor.role === roles.SALES && jobs.some((item) => !isDispatchInSalesPortfolio(item, actor, db)))) return refuse(res, 404, "PACK_NOT_FOUND", "Invoice pack not found.");
  if (pack.status !== PACK_STATUS.INVOICE_RECORDED || !packInvoice(db, pack)?.invoice_file_id) return refuse(res, 409, "INVOICE_NOT_READY", "Record the invoice and attach its file first.");
  if (hasUnresolvedInvoicePackEmail(db, pack.id)) return refuse(res, 409, "EMAIL_OUTCOME_UNRESOLVED", "An ORAC email may have reached the client. Admin must check the sent mailbox and record its outcome before sending another way.");
  const currentContent = contentForPack(db, pack, job);
  if (!currentContent || packHash(currentContent) !== pack.content_hash || !hasSignedPaperApproval(db, pack.content)) return refuse(res, 409, "PACK_CHANGED", "The signed evidence changed. Review the invoice before sending.");
  const before = summaryOf(pack);
  pack.status = PACK_STATUS.WITH_CLIENT;
  pack.sent_at = new Date().toISOString();
  pack.delivery_record = { reference: req.body.sent_reference, channel: "external_email", recorded_by: actor.id, recorded_at: pack.sent_at };
  store.audit(db, actor, "invoice_pack", pack.id, "INVOICE_AND_SIGNED_SHEETS_SENT", before, summaryOf(pack));
  return res.json({ success: true, data: staffPack(db, pack) });
}

// Download a draft for the email client. This never sends mail or changes the pack.
function staffInvoicePack(req, res) {
  const actor = actorOf(req);
  requirePermission(actor, "sendInvoicePack");
  const pack = (req.db.invoice_packs || []).find(item => item.id === req.params.id);
  const jobs = packJobs(req.db, pack);
  const job = jobs.find((item) => item.id === pack.dispatch_card_id) || jobs[0];
  if (!job || jobs.length !== packDispatchIds(pack).length || (actor.role === roles.SALES && jobs.some((item) => !isDispatchInSalesPortfolio(item, actor, req.db)))) {
    refuse(res, 404, "PACK_NOT_FOUND", "Invoice pack not found.");
    return null;
  }
  return { actor, pack, job, jobs };
}

async function buildInvoiceEmailAttachments(res, db, store, pack, job, jobs = [job]) {
  const invoice = packInvoice(db, pack);
  if (pack.invoice_authorisation?.source !== "signed_paper" || !invoice?.invoice_file_id ||
      ![PACK_STATUS.INVOICE_RECORDED, PACK_STATUS.WITH_CLIENT].includes(pack.status)) {
    refuse(res, 409, "INVOICE_NOT_READY", "Record the Pastel invoice before preparing the email.");
    return null;
  }
  const currentContent = contentForPack(db, pack, job);
  if (!currentContent || packHash(currentContent) !== pack.content_hash || !hasSignedPaperApproval(db, pack.content)) {
    refuse(res, 409, "PACK_CHANGED", "The signed evidence changed. Review the invoice first.");
    return null;
  }
  const paperRows = pack.content.time.filter((row) => row.paper_file_id);
  const ids = [...new Set([invoice.invoice_file_id, ...paperRows.map(row => row.paper_file_id)])];
  const rows = new Set(pack.content.time.map(row => row.timesheet_id));
  const sheets = new Set(ids.slice(1));
  if ((db.field_worksheets || []).some(sheet => sheets.has(sheet.paper_file_id) && !rows.has(sheet.id) && !sheet.superseded_by)) {
    refuse(res, 409, "SHARED_SCAN", "A scan also covers work outside this pack. Check the signed sheets before sharing.");
    return null;
  }
  const attachments = [];
  let bytes = 0;
  for (const id of ids) {
    const file = (db.paper_files || []).find(item => item.id === id && item.client_id === pack.client_id);
    const isInvoice = id === invoice.invoice_file_id;
    const sourceRows = paperRows.filter((row) => row.paper_file_id === id);
    const sourceJobIds = new Set(sourceRows.map((row) => row.dispatch_card_id || job.id));
    if (!file || (isInvoice ? file.purpose !== "pastel_invoice" || !packDispatchIds(pack).includes(file.dispatch_card_id || job.id)
      : Boolean(file.purpose) || sourceJobIds.size !== 1 || !jobs.some((source) => source.id === [...sourceJobIds][0]))) {
      refuse(res, 409, "PACK_FILE_MISSING", "An invoice or signed Timesheet is missing.");
      return null;
    }
    const content = await paperFileContent(store, file);
    if (!content) { refuse(res, 409, "PACK_FILE_INVALID", "An attachment could not be verified."); return null; }
    const ext = { "application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }[file.mime_type];
    if (!ext || !holdsType(file.mime_type, content)) { refuse(res, 409, "PACK_FILE_INVALID", "Check the invoice and signed scans."); return null; }
    bytes += content.length;
    if (bytes > 15 * 1024 * 1024) { refuse(res, 413, "PACK_TOO_LARGE", "These attachments exceed 15 MB. Arrange secure delivery with the client."); return null; }
    const sourceJobId = isInvoice ? file.dispatch_card_id : [...sourceJobIds][0];
    const sourceJob = jobs.find((source) => source.id === sourceJobId) || job;
    attachments.push({ filename: (isInvoice ? "Invoice" : `Signed-Timesheet-${sourceJob.dispatch_number || sourceJob.id}`) + "." + ext, contentType: file.mime_type, content });
  }
  attachments.push({ filename: "Work-and-materials.pdf", contentType: "application/pdf",
    content: generateControlledPdf(clientPackPdfModel(pack, packStatus(db, pack), db.company_profile, invoice)) });
  if (bytes + attachments.at(-1).content.length > 15 * 1024 * 1024) { refuse(res, 413, "PACK_TOO_LARGE", "These attachments exceed 15 MB. Arrange secure delivery with the client."); return null; }
  const subject = `Invoice ${invoice.invoice_number} | ${pack.content.quotation.number}`.replace(/[\r\n\0]/g, " ");
  const body = "Dear client,\n\nPlease find invoice " + invoice.invoice_number + " and the signed Timesheets and work summary attached. Please reply with the invoice reference and your decision.\n\nKind regards,\nORAC Systems";
  return { invoice, attachments, subject, body };
}

// Download a draft for a company email client. This never sends mail or changes the pack.
export async function downloadInvoiceEmailDraft(req, res) {
  const found = staffInvoicePack(req, res);
  if (!found) return;
  const { pack, job, jobs } = found;
  const payload = await buildInvoiceEmailAttachments(res, req.db, req.store, pack, job, jobs);
  if (!payload) return;
  const { attachments, subject, body } = payload;
  const { payload: mime } = buildMimeMessage({ from: "draft@example.invalid", to: "draft@example.invalid", toName: "", subject, body, attachments });
  const draft = "X-Unsent: 1\r\n" + mime.replace(/^(From|To):[^\r\n]*\r\n/gm, "");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Disposition", 'attachment; filename="invoice-email-draft.eml"');
  return res.type("message/rfc822").send(draft);
}

export async function sendInvoicePackEmail(req, res) {
  const found = staffInvoicePack(req, res);
  if (!found) return;
  const { actor, pack, job, jobs } = found;
  const payload = await buildInvoiceEmailAttachments(res, req.db, req.store, pack, job, jobs);
  if (!payload) return;
  try {
    const result = await sendInvoicePackEmailService({
      packId: pack.id, recipientEmail: req.body.recipient_email, idempotencyKey: req.body.idempotency_key,
      resendOf: req.body.resend_of || null, resendReason: req.body.resend_reason || null,
      attachments: payload.attachments, invoice: payload.invoice, pack, actor, store: req.store, db: req.db, checkpointWrite: req.checkpointWrite
    });
    return res.json({ success: true, data: result });
  } catch (error) {
    if (error.saveSendOutcome === true) req.persistOnFailure = true;
    return refuse(res, error.status || 500, error.code || "INVOICE_EMAIL_FAILED", error.message, error.data || {});
  }
}

export function recoverInvoicePackEmail(req, res) {
  const found = staffInvoicePack(req, res);
  if (!found) return;
  try {
    const result = resolveInvoicePackEmail({ packId: found.pack.id, evidenceId: req.body.evidence_id, outcome: req.body.outcome, note: req.body.note, actor: found.actor, store: req.store, db: req.db });
    return res.json({ success: true, data: result });
  } catch (error) {
    if (error.saveSendOutcome === true) req.persistOnFailure = true;
    return refuse(res, error.status || 500, error.code || "INVOICE_EMAIL_RECOVERY_FAILED", error.message, error.data || {});
  }
}

// Sales records an external reply as evidence. The named client is not an authenticated portal user.
export function recordClientEmailReply(req, res) {
  const found = staffInvoicePack(req, res);
  if (!found) return;
  const { actor, pack, job } = found;
  const { db, store, body } = req;
  const invoice = packInvoice(db, pack);
  const client = (db.clients || []).find(item => item.id === pack.client_id);
  const approvedSenders = [client?.contact_email, client?.email, ...(db.users || []).filter(user => user.role === roles.CLIENT_VIEWER && user.client_id === pack.client_id && user.is_active !== false).map(user => user.email)].map(normalizeEmail).filter(Boolean);
  if (!approvedSenders.includes(normalizeEmail(body.sender_email))) return refuse(res, 403, "CLIENT_SENDER_UNRECOGNIZED", "The sender email is not saved for this client. Ask Admin to update the client contact or Client Viewer account.");
  if (![PACK_STATUS.WITH_CLIENT, PACK_STATUS.PAYMENT_QUERY].includes(pack.status) || !pack.delivery_record || pack.invoice_authorisation?.source !== "signed_paper" || !invoice) {
    return refuse(res, 409, "PACK_NOT_AWAITING_REPLY", "Record delivery of the invoice before recording a client reply.");
  }
  if (body.invoice_number !== invoice.invoice_number || invoice.client_id !== pack.client_id || invoice.invoice_pack_id !== pack.id) {
    return refuse(res, 409, "WRONG_INVOICE", "Check which invoice the client answered.");
  }
  const seen = [...(pack.reply_history || []), pack.client_decision].some(item => item?.reply_reference === body.reply_reference);
  if (seen) return refuse(res, 409, "REPLY_ALREADY_RECORDED", "That reply has already been recorded.");
  const currentContent = contentForPack(db, pack, job);
  if (!currentContent || packHash(currentContent) !== pack.content_hash) return refuse(res, 409, "PACK_CHANGED", "The signed evidence changed. Review the invoice first.");
  const upload = readPaperUpload(body.document_content);
  if (upload.error) return refuse(res, 400, "REPLY_FILE_INVALID", upload.error);
  const file = savePaperFile(db, store, actor, { ...upload, filename: body.filename, clientId: pack.client_id, purpose: "client_invoice_reply", dispatchId: job.id });
  const before = summaryOf(pack);
  if (pack.client_decision) pack.reply_history = [...(pack.reply_history || []), pack.client_decision];
  pack.status = body.decision === "accept" ? PACK_STATUS.PAYMENT_APPROVED : PACK_STATUS.PAYMENT_QUERY;
  pack.client_decision = { decision: body.decision, signer_name: body.signer_name, signer_role: body.signer_role,
    comment: body.comment || "", source: "external_email", reply_reference: body.reply_reference, document_file_id: file.id,
    recorded_by: actor.id, sender_email: body.sender_email, checked_sender: true, decided_at: new Date().toISOString() };
  store.audit(db, actor, "invoice_pack", pack.id, body.decision === "accept" ? "CLIENT_EMAIL_PAYMENT_APPROVAL_RECORDED" : "CLIENT_EMAIL_INVOICE_QUERY_RECORDED", before, summaryOf(pack));
  return res.json({ success: true, data: staffPack(db, pack) });
}

// ---- Finance ----
// POST /invoice-packs/:id/issued-invoice  Records the invoice Finance already issued in Pastel. It never sends anything to Pastel.
export function recordPastelInvoice(req, res) {
  const actor = actorOf(req);
  requirePermission(actor, "recordPastelInvoice");
  const { db, store, body } = req;
  const pack = (db.invoice_packs || []).find((item) => item.id === req.params.id);
  const jobs = packJobs(db, pack);
  const job = jobs.find((item) => item.id === pack.dispatch_card_id) || jobs[0];
  if (!job || jobs.length !== packDispatchIds(pack).length) return refuse(res, 404, "PACK_NOT_FOUND", "Invoice pack not found.");
  const current = packInvoice(db, pack);
  if (current) {
    if (current.invoice_number === body.invoice_number && cents(current.total_amount) === cents(body.total_amount)) {
      return res.json({ success: true, data: invoiceView(db, current), idempotent_replay: true });
    }
    return refuse(res, 409, "ALREADY_INVOICED", `This pack is already invoiced (${current.invoice_number}).`);
  }
  if (pack.sent_by === actor.id) return refuse(res, 403, "INVOICE_SECOND_PERSON", "The person who sent this pack cannot also record its invoice. Ask another Finance user or an Admin.");
  if (![PACK_STATUS.ACCEPTED, PACK_STATUS.READY_TO_INVOICE].includes(pack.status)) return refuse(res, 409, "PACK_NOT_ACCEPTED", "The pack is not approved for invoicing.");
  if (pack.status === PACK_STATUS.READY_TO_INVOICE && !body.file_content) return refuse(res, 422, "INVOICE_FILE_REQUIRED", "Attach the invoice for Sales to send with the signed Timesheets.");
  const problems = multiJobProblems(db, jobs);
  if (problems.length) return refuse(res, 409, "PACK_NOT_READY", "Records on this Job Card need attention first.", { problems });
  const currentContent = contentForPack(db, pack, job);
  if (!currentContent || packHash(currentContent) !== pack.content_hash) {
    return refuse(res, 409, "PACK_CHANGED", "The records changed after the client accepted this pack. Sales must send the updated pack first.");
  }
  const { quote, po } = quoteAndPo(db, job);
  const problem = pastelInvoiceProblem(db, { quote, po }, body, formatBusinessDate(new Date()));
  if (problem) return refuse(res, 422, "PASTEL_INVOICE_INVALID", problem);
  let file = null;
  if (body.file_content) {
    const upload = readPaperUpload(body.file_content);
    if (upload.error) return refuse(res, 400, "INVOICE_FILE_INVALID", upload.error);
    file = savePaperFile(db, store, actor, { ...upload, filename: body.filename || `${body.invoice_number}.pdf`, clientId: pack.client_id, purpose: "pastel_invoice", dispatchId: job.id });
  }
  const now = new Date().toISOString();
  const invoice = {
    id: store.id("inv"), source: PASTEL_SOURCE, invoice_number: body.invoice_number, invoice_date: body.invoice_date,
    quotation_id: quote.id, client_id: pack.client_id, purchase_order_id: po.id, dispatch_card_id: job.id, dispatch_card_ids: packDispatchIds(pack), invoice_pack_id: pack.id,
    currency: body.currency, net_amount: cents(body.net_amount) / 100, tax_amount: cents(body.tax_amount) / 100, total_amount: cents(body.total_amount) / 100,
    ...(body.due_date ? { due_date: body.due_date } : {}), invoice_file_id: file?.id || null,
    status: "sent", generated_by: actor.id, issued_by: actor.id, generated_at: now
  };
  db.invoices.push(invoice);
  pack.invoice_id = invoice.id;
  if (pack.invoice_authorisation?.source === "signed_paper") pack.status = PACK_STATUS.INVOICE_RECORDED;
  // The billed quantities, so a later delivery on the same order is billed once. Pastel holds the line prices.
  const ordered = (db.quote_lines || []).filter((line) => line.quotation_id === quote.id);
  const billed = pack.content.deliveries.length ? pack.content.deliveries
    : ordered.length === 1 ? jobs.map((source) => ({ dispatch_card_id: source.id, quote_line_id: ordered[0].id, description: ordered[0].description,
      quantity: pack.content.time.filter((row) => (row.dispatch_card_id || job.id) === source.id).reduce((sum, row) => sum + Number(row.total || 0), 0), unit: "h" })).filter((item) => item.quantity > 0)
    : [];
  for (const item of billed) {
    db.invoice_lines.push({
      id: store.id("il"), invoice_id: invoice.id, dispatch_card_id: item.dispatch_card_id || job.id, quote_line_id: item.quote_line_id, delivery_id: item.delivery_id || null, description: item.description,
      quantity: item.quantity, unit_of_measure: item.unit, ...(billed.length === 1 ? { line_total: invoice.net_amount } : {})
    });
  }
  const before = { ...quote };
  const quoteJobs = db.dispatch_cards.filter((item) => item.quotation_id === quote.id);
  const more = quoteJobs.some((source) => !closingInvoice(db, source) || hasMoreToBill(db, source));
  if (!more) quote.status = "Invoiced";
  quote.updated_at = now;
  store.audit(db, actor, "invoice", invoice.id, "PASTEL_INVOICE_RECORDED", null, invoice);
  store.audit(db, actor, "quotation", quote.id, more ? "QUOTE_PARTIAL_INVOICE_ISSUED" : "QUOTE_TRANSITION_Field_Dispatch_TO_Invoiced", before, quote);
  return res.status(201).json({ success: true, data: invoiceView(db, invoice) });
}

// ---- Amended PO from the client ----
// POST /purchase_orders/:id/client-amendments  Sales records the amended PO with the client's own document attached.
export function recordClientPoAmendment(req, res) {
  const actor = actorOf(req);
  requirePermission(actor, "recordClientPoAmendment");
  const { db, store, body } = req;
  const po = db.purchase_orders.find((item) => item.id === req.params.id);
  if (!po || (actor.role === roles.SALES && !isPurchaseOrderInSalesPortfolio(po, actor, db))) return refuse(res, 404, "PO_NOT_FOUND", "Purchase order not found.");
  if (po.status !== "verified") return refuse(res, 409, "PO_NOT_VERIFIED", "Only a verified PO can be amended. Correct the PO that is waiting instead.");
  if (pendingAmendment(db, po.id)) return refuse(res, 409, "PO_AMENDMENT_WAITING", "An amended PO is already waiting for Finance.");
  const jobs = db.dispatch_cards.filter((item) => item.quotation_id === po.quotation_id);
  if (jobs.some((job) => closingInvoice(db, job))) return refuse(res, 409, "ALREADY_INVOICED", "A Job Card on this quotation is already fully invoiced, so its PO cannot change.");
  if (cents(body.new_amount) === cents(po.po_amount) && body.po_reference === po.po_reference) return refuse(res, 409, "PO_UNCHANGED", "The amended PO has the same reference and amount as the current one.");
  const clash = db.purchase_orders.find((item) => item.id !== po.id && item.client_id === po.client_id && !["rejected", "cancelled"].includes(item.status) && String(item.po_reference).trim().toLowerCase() === body.po_reference.toLowerCase());
  if (clash) return refuse(res, 409, "DUPLICATE_PO_REFERENCE", `${poName(body.po_reference)} is already used on another quotation for this client.`);
  const upload = readPaperUpload(body.document_content);
  if (upload.error) return refuse(res, 400, "PO_DOCUMENT_INVALID", upload.error.replace("the signed paper", "the amended PO").replace("The signed paper", "The amended PO"));
  const file = savePaperFile(db, store, actor, { ...upload, filename: body.filename, clientId: po.client_id, purpose: "po_amendment", dispatchId: jobs[0]?.id || null });
  const request = {
    id: store.id("poreq"), purchase_order_id: po.id, status: "pending", po_reference: body.po_reference, new_amount: cents(body.new_amount) / 100,
    previous_reference: po.po_reference, previous_amount: po.po_amount, received_on: body.received_on, reason: body.reason, document_file_id: file.id,
    recorded_by: actor.id, recorded_at: new Date().toISOString()
  };
  db.po_amendment_requests.push(request);
  store.audit(db, actor, "po_amendment_request", request.id, "CLIENT_PO_AMENDMENT_RECORDED", null, request);
  return res.status(201).json({ success: true, data: { ...requestView(db, request), document: publicPaperFile(file) } });
}

// POST /po-amendment-requests/:id/decision  A second person in Finance checks the document and approves or refuses it.
export function decideClientPoAmendment(req, res) {
  const actor = actorOf(req);
  requirePermission(actor, "approveAmendment");
  const { db, store, body } = req;
  const request = (db.po_amendment_requests || []).find((item) => item.id === req.params.id);
  const po = request && db.purchase_orders.find((item) => item.id === request.purchase_order_id);
  if (!po) return refuse(res, 404, "PO_AMENDMENT_NOT_FOUND", "Amended PO not found.");
  if (request.status !== "pending") return refuse(res, 409, "PO_AMENDMENT_DECIDED", "This amended PO was already decided.");
  if (request.recorded_by === actor.id || po.verified_by === actor.id) {
    return refuse(res, 403, "PO_AMENDMENT_SECOND_PERSON", "The person who recorded this amendment or verified the original PO cannot approve it. Ask another Finance user or an Admin.");
  }
  if (body.decision === "reject" && !body.note) return refuse(res, 400, "REASON_REQUIRED", "Give Sales the reason.");
  const jobs = db.dispatch_cards.filter((item) => item.quotation_id === po.quotation_id);
  if (body.decision === "approve" && jobs.some((job) => closingInvoice(db, job))) return refuse(res, 409, "ALREADY_INVOICED", "A Job Card on this quotation is already fully invoiced, so its PO cannot change.");
  const now = new Date().toISOString();
  const before = { ...request };
  Object.assign(request, { status: body.decision === "approve" ? "approved" : "rejected", decided_by: actor.id, decided_at: now, decision_note: body.note || "" });
  if (body.decision === "approve") {
    const poBefore = { ...po };
    const amendment = {
      id: store.id("amend"), purchase_order_id: po.id, source: "client_document", request_id: request.id, reason: request.reason,
      previous_amount: po.po_amount, new_amount: request.new_amount, previous_reference: po.po_reference, po_reference: request.po_reference,
      received_on: request.received_on, document_file_id: request.document_file_id, recorded_by: request.recorded_by, approved_by: actor.id, approved_at: now
    };
    db.po_amendments.push(amendment);
    po.po_amount = request.new_amount;
    po.po_amount_cents = cents(request.new_amount);
    po.po_reference = request.po_reference;
    po.requires_amendment = false;
    store.recalculateVariance(db, po.id);
    store.audit(db, actor, "po_amendment", amendment.id, "PO_AMENDMENT_APPROVED", poBefore, { po, amendment });
  } else {
    store.audit(db, actor, "po_amendment_request", request.id, "CLIENT_PO_AMENDMENT_REJECTED", before, request);
  }
  return res.json({ success: true, data: requestView(db, request) });
}

// GET /documents/invoice-packs/:id.pdf  The pack as one document, for staff and for the client it was sent to.
export function getInvoicePackPdf(req, res) {
  const actor = actorOf(req);
  const { db } = req;
  const pack = (db.invoice_packs || []).find((item) => item.id === req.params.id);
  const jobs = packJobs(db, pack);
  const job = jobs.find((item) => item.id === pack.dispatch_card_id) || jobs[0];
  const allowed = job && jobs.length === packDispatchIds(pack).length && actor && (actor.role === roles.CLIENT_VIEWER
    ? canAccessClientPack(db, actor, pack) && pack.status !== PACK_STATUS.REPLACED
    : hasPermission(actor, "viewInvoiceReadiness") && (actor.role !== roles.SALES || jobs.every((item) => isDispatchInSalesPortfolio(item, actor, db))));
  if (!allowed) return refuse(res, 404, "PACK_NOT_FOUND", "Invoice pack not found.");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Disposition", `inline; filename="${pack.reference.replace(/[^\w.-]/g, "_")}.pdf"`);
  return res.type("application/pdf").send(generateControlledPdf(clientPackPdfModel(pack, packStatus(db, pack), db.company_profile, packInvoice(db, pack))));
}
