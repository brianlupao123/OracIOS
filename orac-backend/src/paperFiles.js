// Signed paper files: one stored copy of a signed sheet, shared by every Timesheet typed from it.
//
// Why not inside the Timesheet: ORAC's PostgreSQL store is one JSONB record with a hard 256 MB limit. A photo kept
// on the Timesheet was copied again into every audit entry (8 copies, 4.8 MB per approved Timesheet), so about 55
// paper Timesheets would have stopped every save in ORAC. The record here holds only the details; the PostgreSQL
// store moves the bytes into its own table in the same transaction (see postgresStore.js). The JSON store used for
// local work keeps them on the record.
import { createHash } from "node:crypto";
import { roles } from "./permissions.js";
import { activeGrantFor } from "./dispatchCardGrants.js";
import { flag } from "./timesheetWorkflow.js";
import { collectionGuards, isDispatchInSalesPortfolio, scopeOperationalData } from "./controllers/coreController.js";
import { decodeBase64, holdsType } from "./fileContent.js";
import { sanitiseFilename, validateMimeType } from "./services/fileUploadService.js";

export const MAX_PAPER_FILE_BYTES = 5 * 1024 * 1024;
export const PAPER_FILE_PATH = "/api/paper-files/";

const DATA_URL_START = /^data:([^;,]+);base64,/i;

/**
 * Checks an uploaded data URL. Returns { mime, buffer } or { error }. Every signed paper, amended PO and invoice file
 * goes through here, whether it is uploaded on its own or sent inside a form.
 */
export function readPaperUpload(dataUrl) {
  const value = String(dataUrl || "");
  const match = DATA_URL_START.exec(value);
  if (!match) return { error: "Attach a photo or a PDF of the signed paper." };
  const mime = match[1].toLowerCase();
  if (!validateMimeType(mime, "quality_evidence").valid) return { error: "The signed paper must be a JPG, PNG or WEBP picture, or a PDF." };
  const buffer = decodeBase64(value.slice(match[0].length));
  if (buffer?.length > MAX_PAPER_FILE_BYTES) return { error: `This file is larger than ${MAX_PAPER_FILE_BYTES / 1024 / 1024} MB. Take a photo of the paper, or scan it at a lower quality.` };
  if (!buffer || !holdsType(mime, buffer)) return { error: "This file could not be read as a picture or PDF. Take the photo again or choose another file." };
  return { mime, buffer };
}

/**
 * Stores a file once. The same file from the same person for the same client returns the copy already stored.
 * `purpose` marks a commercial document ("po_amendment" or "pastel_invoice"); signed Timesheets leave it out.
 */
export function savePaperFile(db, store, actor, { mime, buffer, filename, clientId, purpose, dispatchId }) {
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  db.paper_files ||= [];
  const existing = db.paper_files.find((f) => f.sha256 === sha256 && f.uploaded_by === actor.id && f.client_id === (clientId || null) && f.purpose === purpose);
  if (existing) return existing;
  const file = {
    id: store.id("pfile"),
    client_id: clientId || null,
    ...(purpose ? { purpose, dispatch_card_id: dispatchId || null } : {}),
    filename: sanitiseFilename(filename).safe || `signed-paper.${mime === "application/pdf" ? "pdf" : mime.split("/")[1]}`,
    mime_type: mime,
    size_bytes: buffer.length,
    sha256,
    uploaded_by: actor.id,
    uploaded_by_name: actor.name || null,
    uploaded_at: new Date().toISOString(),
    content_base64: buffer.toString("base64")
  };
  db.paper_files.push(file);
  store.audit(db, actor, "paper_file", file.id, "PAPER_FILE_STORED", null, publicPaperFile(file));
  return file;
}

export function publicPaperFile(file) {
  const { content_base64, ...details } = file;
  return details;
}

/** The stored bytes, or null when they are missing or no longer match the recorded hash. */
export async function paperFileContent(store, file) {
  const buffer = file.content_base64 ? Buffer.from(file.content_base64, "base64") : await store.readStoredFile?.(file.id);
  if (!buffer || createHash("sha256").update(buffer).digest("hex") !== file.sha256) return null;
  return buffer;
}

/**
 * Who may open a signed sheet. It follows the Timesheets typed from it, never a separate rule.
 * A sheet can list several workers, so a Technician opens it only when every Timesheet on it is their own, and a
 * client only for their own company and (where Job Card access is granted one by one) every Job Card on it.
 */
export function canOpenPaperFile(db, actor, file) {
  if (!actor || actor.is_active === false) return false;
  if (file.purpose) return canOpenCommercialFile(db, actor, file);
  const linked = (db.field_worksheets || []).filter((w) => w.paper_file_id === file.id);
  if (actor.role === roles.CLIENT_VIEWER) {
    return Boolean(actor.client_id) && file.client_id === actor.client_id && linked.some((w) => w.status !== "Draft")
      && (!flag("BATCH_C") || linked.every((w) => activeGrantFor(db, actor.id, w.dispatch_card_id)));
  }
  if (actor.role === roles.ADMIN || file.uploaded_by === actor.id) return true;
  // Finance has no Timesheet access. It may check a signed sheet once Sales has put it in an invoice pack.
  if (actor.role === roles.FINANCE) return (db.invoice_packs || []).some((pack) => pack.content.time.some((row) => row.paper_file_id === file.id));
  if (!linked.length || !collectionGuards.field_worksheets.includes(actor.role)) return false;
  const visible = scopeOperationalData(linked, "field_worksheets", actor, db);
  return actor.role === roles.TECHNICIAN ? visible.length === linked.length : visible.length > 0;
}

// A client's amended PO or an issued Pastel invoice: the people who handle that job's money, and that client.
function canOpenCommercialFile(db, actor, file) {
  if (file.purpose === "initial_po") {
    const linked = (db.purchase_orders || []).some(po => po.document_file_id === file.id && po.client_id === file.client_id);
    return linked && ([roles.ADMIN, roles.FINANCE].includes(actor.role) ||
      (actor.role === roles.SALES && file.uploaded_by === actor.id));
  }
  if (actor.role === roles.CLIENT_VIEWER && file.purpose === "pastel_invoice" && (db.invoice_packs || []).some(p => p.invoice_authorisation?.source === "signed_paper" && p.status === "Invoice_Recorded" && (db.invoices || []).some(i => i.id === p.invoice_id && i.invoice_file_id === file.id))) return false;
  if (actor.role === roles.CLIENT_VIEWER) return Boolean(actor.client_id) && file.client_id === actor.client_id
    && (!flag("BATCH_C") || (Boolean(file.dispatch_card_id) && Boolean(activeGrantFor(db, actor.id, file.dispatch_card_id))
      && (file.purpose !== "pastel_invoice" || (db.invoice_packs || []).filter((pack) => (db.invoices || []).some((invoice) => invoice.id === pack.invoice_id && invoice.invoice_file_id === file.id))
        .every((pack) => [...new Set([...(pack.dispatch_card_ids || []), pack.dispatch_card_id].filter(Boolean))].every((id) => activeGrantFor(db, actor.id, id))))));
  if ([roles.ADMIN, roles.FINANCE, roles.MANAGEMENT].includes(actor.role) || file.uploaded_by === actor.id) return true;
  return isDispatchInSalesPortfolio((db.dispatch_cards || []).find((job) => job.id === file.dispatch_card_id), actor, db);
}

/**
 * Applies the signed paper sent with a Timesheet: a file already stored (paper_file_id), or a picture inside the
 * request, which is stored once and replaced by its link. Returns refusal text or null.
 * `current` is the signed copy the Timesheet already had. A form may send it back unchanged; anything else must be a
 * real picture or PDF, because the signed copy stands in for the worker's signature.
 */
export function applyPaperFile(db, store, actor, record, body, clientId, current = null) {
  if (body.paper_file_id !== undefined) {
    const file = (db.paper_files || []).find((f) => f.id === body.paper_file_id);
    if (!file || !canOpenPaperFile(db, actor, file)) return "The signed paper was not found. Attach it again.";
    if (file.client_id !== (clientId || null)) return "That signed paper was attached for another client. Attach the sheet that belongs to this Job Card.";
    link(record, file);
    return null;
  }
  const sent = body.signed_copy_image;
  if (sent === undefined || (sent && sent === current)) return null;
  if (!sent) {
    delete record.paper_file_id;
    return null;
  }
  const upload = readPaperUpload(sent);
  if (upload.error) return upload.error;
  link(record, savePaperFile(db, store, actor, { ...upload, clientId }));
  return null;
}

function link(record, file) {
  record.paper_file_id = file.id;
  record.signed_copy_image = PAPER_FILE_PATH + file.id;
  if (record.paper_entry) {
    record.paper_entry.scan_reference = record.signed_copy_image;
    record.paper_entry.scan_hash = file.sha256;
  }
}
