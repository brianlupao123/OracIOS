// Signed crew sheets: one stored paper file, many Timesheets.
//
// Sales types a signed sheet once. Each row becomes the same Timesheet that a single Paper Entry makes, through the
// same checks (prepareWorksheet), and keeps its own worker, Job Card, date and hours. A sheet is saved as a whole:
// if any row is refused nothing is saved, and the reply names each refused row so it can be corrected.
import { requirePermission, roles } from "../permissions.js";
import { PAPER_SOURCE, isPaperEntry } from "../paperEntry.js";
import { applyPaperFile, canOpenPaperFile, paperFileContent, publicPaperFile, readPaperUpload, savePaperFile } from "../paperFiles.js";
import {
  addPreparedWorksheet, dispatchClientId, prepareWorksheet, submitPreparedWorksheet, worksheetDispatchRefusal
} from "./dispatchController.js";

const PAPER_ROLES = [roles.SALES, roles.SUPERVISOR, roles.ADMIN];

function paperActor(req) {
  const actor = req.db.users.find((user) => user.id === req.user.id);
  requirePermission(actor, "createWorksheet");
  if (!PAPER_ROLES.includes(actor.role)) {
    throw Object.assign(new Error("Signed paper is entered by Sales, the assigned Supervisor or an Admin."), { status: 403 });
  }
  return actor;
}

const refuseRows = (res, issues, total) => res.status(422).json({
  success: false, code: "PAPER_ROWS_REFUSED", issues,
  message: `Nothing was saved. ${issues.length} of ${total} rows need correcting.`
});

const sumHours = (sheets) => Math.round(sheets.reduce((sum, item) => sum + Number(item.hours || 0), 0) * 100) / 100;

// The worker signed the paper, so the sheet itself is the worker's sign-off.
const paperSignoff = (name, date) => ({ employee: { name: name || "", date, method: "paper_scan" } });

// POST /paper-files  Stores one photo or PDF of a signed sheet for a Job Card the person may enter paper for.
export function uploadPaperFile(req, res) {
  const actor = paperActor(req);
  const job = req.db.dispatch_cards.find((item) => item.id === req.body.dispatch_card_id);
  if (!job) return res.status(404).json({ success: false, message: "Job Card not found." });
  const refusal = worksheetDispatchRefusal(actor, job, req.db);
  if (refusal) return res.status(403).json({ success: false, message: refusal });
  const upload = readPaperUpload(req.body.content);
  if (upload.error) return res.status(400).json({ success: false, code: "PAPER_FILE_INVALID", message: upload.error });
  const file = savePaperFile(req.db, req.store, actor, { ...upload, filename: req.body.filename, clientId: dispatchClientId(req.db, job) });
  return res.json({ success: true, data: publicPaperFile(file) });
}

// GET /paper-files/:id  The picture or PDF itself. "Not yours" and "does not exist" get the same answer.
export async function openPaperFile(req, res, next) {
  try {
    const actor = req.db.users.find((user) => user.id === req.user.id);
    const file = (req.db.paper_files || []).find((item) => item.id === req.params.id);
    if (!file || !canOpenPaperFile(req.db, actor, file)) return res.status(404).json({ success: false, message: "Signed paper not found." });
    const content = await paperFileContent(req.store, file);
    if (!content) {
      return res.status(503).json({ success: false, code: "PAPER_FILE_UNAVAILABLE", message: "The signed paper is recorded but its file could not be read. Tell the ORAC administrator." });
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Disposition", `inline; filename="${file.filename}"`);
    return res.type(file.mime_type).send(content);
  } catch (error) {
    return next(error);
  }
}

// The client supervisor signed the paper, and that signature is the client's approval (agreed rule, 16 December 2026).
// The Timesheet goes straight to ORAC's own review instead of waiting for a click in the client portal.
function signedPaperProblem(db, worksheet, job) {
  const file = (db.paper_files || []).find((f) => f.id === worksheet.paper_file_id);
  return !file || file.purpose || file.client_id !== dispatchClientId(db, job) || !worksheet.paper_entry?.signatory_name_on_paper
    ? "Attach the signed client sheet and enter the client signatory first." : null;
}

function recordSignedPaperApproval(req, actor, worksheet) {
  const before = { ...worksheet };
  const now = new Date().toISOString();
  worksheet.status = "Client_Acknowledged";
  worksheet.client_acknowledgement = { id: req.store.id("wsack"), source: "signed_paper", signer_name: worksheet.paper_entry.signatory_name_on_paper, signer_role: "Client supervisor", recorded_by: actor.id, acknowledged_at: now, paper_file_id: worksheet.paper_file_id };
  worksheet.updated_at = now;
  req.store.audit(req.db, actor, "field_worksheet", worksheet.id, "WORKSHEET_SIGNED_PAPER_RECORDED", before, worksheet);
}

// POST /field_worksheets/paper-sheet  Saves every row of one signed sheet, or none.
export function createPaperSheet(req, res) {
  const actor = paperActor(req);
  const { rows, client_request_id: requestId, submit = false, paper_file_id: fileId, client_paper_reference, signatory_name_on_paper, confirm_client_signature: signed = false } = req.body;
  if (signed && (!submit || !fileId)) {
    return res.status(422).json({ success: false, code: "SIGNED_PAPER_REQUIRED", message: "Attach the signed sheet and send it to record the client's signature as approval." });
  }
  const prepared = [];
  const replayed = [];
  const issues = [];
  rows.forEach((row, index) => {
    const worker = row.technician_id ? req.db.users.find((user) => user.id === row.technician_id) : null;
    const result = prepareWorksheet(req, actor, row.dispatch_card_id, {
      ...row, submit, client_paper_reference, signatory_name_on_paper,
      source: PAPER_SOURCE,
      client_request_id: `${requestId}:${index + 1}`,
      ...(row.technician_id ? {} : { worker_type: "contractor" }),
      ...(fileId ? { paper_file_id: fileId, signatures: paperSignoff(worker?.name || row.worker_name, row.work_date) } : {})
    }, prepared);
    if (result.refusal) issues.push({ row: index + 1, code: result.refusal.code || null, message: result.refusal.message });
    else (result.replayed ? replayed : prepared).push(result.worksheet);
  });
  if (signed) {
    prepared.forEach((worksheet, index) => {
      const problem = signedPaperProblem(req.db, worksheet, req.db.dispatch_cards.find((item) => item.id === worksheet.dispatch_card_id));
      if (problem) issues.push({ row: index + 1, code: "SIGNED_PAPER_REQUIRED", message: problem });
    });
  }
  if (issues.length) return refuseRows(res, issues, rows.length);
  // A repeated request returns the first result. A mix means rows were added after the sheet was saved.
  if (replayed.length && prepared.length) {
    return res.status(409).json({ success: false, code: "PAPER_SHEET_CHANGED", message: "Part of this sheet is already saved. Nothing was added. Open a new crew sheet for the remaining rows." });
  }
  for (const worksheet of prepared) {
    addPreparedWorksheet(req, actor, worksheet);
    if (signed) recordSignedPaperApproval(req, actor, worksheet);
  }
  const saved = prepared.length ? prepared : replayed;
  return res.json({
    success: true,
    data: { count: saved.length, hours: sumHours(saved), status: saved[0].status, replayed: replayed.length > 0, worksheet_ids: saved.map((item) => item.id) }
  });
}

// POST /field_worksheets/:id/remove-paper-draft  Takes out a paper draft typed by mistake, such as the wrong worker.
// Only the person who typed it may remove it, and only before it was ever sent. The audit trail keeps what it said.
export function removePaperDraft(req, res) {
  const actor = paperActor(req);
  const worksheet = req.db.field_worksheets.find((item) => item.id === req.params.id);
  if (!worksheet || !isPaperEntry(worksheet) || worksheet.created_by !== actor.id) {
    return res.status(404).json({ success: false, message: "This is not one of your paper drafts." });
  }
  if (worksheet.status !== "Draft" || worksheet.submitted_at || worksheet.revises_worksheet_id) {
    return res.status(409).json({ success: false, code: "PAPER_DRAFT_SENT", message: "This Timesheet was already sent, so it cannot be removed." });
  }
  req.db.field_worksheets = req.db.field_worksheets.filter((item) => item !== worksheet);
  req.store.audit(req.db, actor, "field_worksheet", worksheet.id, "PAPER_DRAFT_REMOVED", worksheet, null);
  return res.json({ success: true, data: { id: worksheet.id } });
}

// POST /field_worksheets/paper-send  Attaches the signed sheet (if given) to saved paper drafts and sends them all.
export function sendPaperDrafts(req, res) {
  const actor = paperActor(req);
  const ids = [...new Set(req.body.ids)];
  const sent = [];
  const issues = [];
  ids.forEach((id, index) => {
    const worksheet = req.db.field_worksheets.find((item) => item.id === id);
    const job = worksheet && req.db.dispatch_cards.find((item) => item.id === worksheet.dispatch_card_id);
    const refuse = (message, code = null) => issues.push({ row: index + 1, id, code, message });
    if (!job || !isPaperEntry(worksheet) || worksheet.created_by !== actor.id) return refuse("This is not one of your paper drafts.");
    const access = worksheetDispatchRefusal(actor, job, req.db);
    if (access) return refuse(access);
    const who = `${worksheet.worker_name || "Worker"}, ${worksheet.work_date}: `;
    if (req.body.paper_file_id && ["Draft", "Returned_For_Correction"].includes(worksheet.status)) {
      const fileError = applyPaperFile(req.db, req.store, actor, worksheet, req.body, dispatchClientId(req.db, job));
      if (fileError) return refuse(who + fileError, "PAPER_FILE_INVALID");
      worksheet.signatures = { ...(worksheet.signatures || {}), ...paperSignoff(worksheet.worker_name, worksheet.work_date) };
    }
    if (req.body.confirm_client_signature) {
      const problem = signedPaperProblem(req.db, worksheet, job);
      if (problem) return refuse(who + problem, "SIGNED_PAPER_REQUIRED");
    }
    const refusal = submitPreparedWorksheet(req, actor, worksheet);
    if (refusal) return refuse(who + refusal.message, refusal.code);
    if (req.body.confirm_client_signature) recordSignedPaperApproval(req, actor, worksheet);
    sent.push(worksheet);
  });
  if (issues.length) return refuseRows(res, issues, ids.length);
  return res.json({ success: true, data: { count: sent.length, hours: sumHours(sent), worksheet_ids: sent.map((item) => item.id) } });
}
