// Controlled email delivery for a Pastel invoice and its signed Job Card evidence.
// Provider acceptance is recorded separately from client receipt. Live delivery is opt-in,
// allowlist-bound, and protected by write-ahead evidence plus explicit retry recovery.
import crypto from "node:crypto";
import { roles, requirePermission } from "../permissions.js";
import { holdsType } from "../fileContent.js";
import { sendEmail, getTransportConfig, isRecipientPermitted, normalizeEmail } from "./communicationTransportService.js";
import { recordSystemCommunicationEvidence, transitionCommunicationEvidence, sanitizeAuditText } from "./communicationAuditService.js";

const SEND_KIND = "invoice_pack_email";
const UNRESOLVED = new Set(["send_attempted", "send_uncertain"]);
const inFlight = new Set();
const PLACEHOLDER_EMAIL = /@(?:[^@]+\.)?(?:example|invalid|test|localhost)$|@(?:[^@]+\.)?example\.(?:com|net|org)$/i;
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");
const err = (status, code, message, data) => Object.assign(new Error(message), { status, code, ...(data ? { data } : {}) });
const sendRows = (db, packId) => (db.communication_evidence || []).filter(row => row.entity_type === "invoice_pack" && row.entity_id === packId && row.send_kind === SEND_KIND);

export function invoicePackRecipientOptions(db, pack) {
  const client = (db.clients || []).find(item => item.id === pack?.client_id);
  const sources = [
    [client?.contact_email, "Client contact"],
    [client?.email, "Client account"],
    ...(db.users || []).filter(user => user.role === roles.CLIENT_VIEWER && user.client_id === pack?.client_id && user.is_active !== false)
      .map(user => [user.email, "Client Viewer account"])
  ];
  const recipients = new Map();
  for (const [address, source] of sources) {
    const email = normalizeEmail(address);
    if (!email || PLACEHOLDER_EMAIL.test(email) || !isRecipientPermitted(email) || recipients.has(email)) continue;
    recipients.set(email, { email, source });
  }
  const config = getTransportConfig("invoice-pack");
  return {
    recipients: [...recipients.values()],
    mode: config.dryRun ? "dry_run" : "live_smtp",
    smtp_configured: config.isConfigured,
    can_send: config.dryRun || config.isConfigured,
    message: config.dryRun
      ? "Test mode is active. ORAC will not send email outside the system."
      : config.isConfigured
        ? "The mail server is enabled. Check the saved client address and attached files before sending."
        : "Live email is enabled but the mail server is not configured. No email can be sent."
  };
}

function validateAttachments(attachments) {
  if (!Array.isArray(attachments) || attachments.length < 2) throw err(422, "INVOICE_EMAIL_ATTACHMENTS_REQUIRED", "The invoice and signed work must be attached.");
  let total = 0;
  const manifest = [];
  for (const item of attachments) {
    const extension = String(item?.filename || "").split(".").at(-1)?.toLowerCase();
    const allowed = { "application/pdf": ["pdf"], "image/jpeg": ["jpg", "jpeg"], "image/png": ["png"], "image/webp": ["webp"] };
    if (!item || !Buffer.isBuffer(item.content) || !allowed[item.contentType]?.includes(extension) ||
        !/^[A-Za-z0-9._-]{1,150}$/.test(item.filename) || !holdsType(item.contentType, item.content)) {
      throw err(422, "INVOICE_EMAIL_ATTACHMENT_INVALID", "An invoice email attachment is missing or does not match its file type.");
    }
    if (item.content.length > 10 * 1024 * 1024) throw err(413, "INVOICE_EMAIL_ATTACHMENT_TOO_LARGE", "An attachment is larger than 10 MB.");
    total += item.content.length;
    manifest.push({ filename: item.filename, content_type: item.contentType, sha256: sha256(item.content) });
  }
  if (total > 15 * 1024 * 1024) throw err(413, "INVOICE_EMAIL_TOO_LARGE", "The invoice and evidence exceed the 15 MB email limit. Arrange secure delivery with the client.");
  return { manifest, manifestHash: sha256(JSON.stringify(manifest)) };
}

function resultFromRow(row, pack, replayed = false) {
  const live = row.transport_mode === "live-smtp";
  return {
    success: true, status: live ? "accepted" : "dry_run", mode: row.transport_mode,
    evidence_id: row.id, message_id: row.message_id_header, pack_id: pack.id,
    recipient_email: row.recipient_email, timestamp: row.sent_at, replayed,
    recipient_receipt: row.recovery?.outcome === "receipt_confirmed" ? "confirmed_by_admin" : "not_recorded",
    note: live ? "The mail server accepted the message. This does not confirm delivery to or reading by the client." : "Test mode: no email was transmitted."
  };
}

export function invoicePackEmailHistory(db, packId) {
  return sendRows(db, packId).map(row => ({
    evidence_id: row.id, recipient_email: row.recipient_email, status: row.status, transport_mode: row.transport_mode,
    recorded_at: row.recorded_at, sent_at: row.sent_at || null, message_id: row.message_id_header || null,
    recovery: row.recovery ? { outcome: row.recovery.outcome, note: row.recovery.note, recorded_at: row.recovery.recorded_at } : null,
    audit_gap: row.audit_gap || null
  })).sort((a, b) => String(b.recorded_at).localeCompare(String(a.recorded_at)));
}

export function hasUnresolvedInvoicePackEmail(db, packId) {
  const rows = sendRows(db, packId);
  return rows.some(row => row.transport_mode === "live-smtp" && UNRESOLVED.has(row.status) &&
    !row.recovery && !rows.some(other => other.supersedes === row.id));
}

export async function sendInvoicePackEmail({
  packId, recipientEmail, idempotencyKey, resendOf = null, resendReason = null,
  attachments, invoice, pack, actor, store, db, checkpointWrite, deps = {}
}) {
  if (!actor?.id || actor.is_active === false) throw err(401, "ACTOR_REQUIRED", "An active signed-in user is required.");
  requirePermission(actor, "sendInvoicePack");
  if (!pack || pack.id !== packId || !invoice || invoice.invoice_pack_id !== packId || invoice.client_id !== pack.client_id) {
    throw err(404, "PACK_NOT_FOUND", "Invoice pack not found.");
  }
  if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)) {
    throw err(400, "IDEMPOTENCY_KEY_INVALID", "A valid send reference is required.");
  }
  const recipient = normalizeEmail(recipientEmail);
  if (!isRecipientPermitted(recipient)) throw err(403, "RECIPIENT_NOT_ALLOWED", "This address is not on the approved test or delivery list.");
  if (PLACEHOLDER_EMAIL.test(recipient) || !invoicePackRecipientOptions(db, pack).recipients.some(option => option.email === recipient)) {
    throw err(403, "CLIENT_RECIPIENT_NOT_ASSOCIATED", "Choose an approved email saved for this client. Ask Admin to update the client contact if it is missing.");
  }
  const { manifest, manifestHash } = validateAttachments(attachments);
  const config = getTransportConfig("invoice-pack");
  if (!config.dryRun && !config.isConfigured && !deps.sendEmail) throw err(503, "SMTP_UNCONFIGURED", "Live invoice email is enabled but the mail server is not configured. No email was sent.");
  if (!store || typeof store.audit !== "function") throw err(503, "COMMUNICATION_AUDIT_UNAVAILABLE", "Audit storage is unavailable. No email was sent.");
  if (config.dryRun === false && typeof checkpointWrite !== "function" && !deps.sendEmail) throw err(503, "SEND_RESERVATION_UNAVAILABLE", "The send reservation cannot be saved safely. No email was sent.");

  const subject = `Invoice ${invoice.invoice_number} | ${pack.content?.quotation?.number || pack.reference}`;
  const body = `Dear client,\r\n\r\nPlease find invoice ${invoice.invoice_number} and the signed Timesheets and work summary attached. Please reply with the invoice reference and your decision.\r\n\r\nKind regards,\r\nORAC Systems`;
  const payloadHash = sha256(JSON.stringify({ pack: pack.content_hash, invoice: invoice.invoice_number, subject, manifest }));
  const keyHash = sha256([SEND_KIND, packId, recipient, idempotencyKey, payloadHash].join("|"));
  let attempts = sendRows(db, packId).filter(row => row.transport_mode === "live-smtp" && normalizeEmail(row.recipient_email) === recipient);
  const accepted = attempts.find(row => row.status === "accepted" && row.idempotency_key_hash === keyHash);
  if (accepted) {
    if (accepted.audit_gap) throw err(500, "AUDIT_FAILED_AFTER_ACCEPT", "The mail server accepted this email, but its audit needs Admin review. Do not send it again.", { evidence_id: accepted.id });
    return resultFromRow(accepted, pack, true);
  }
  if (attempts.some(row => row.status === "accepted")) throw err(409, "INVOICE_EMAIL_ALREADY_ACCEPTED", "The mail server already accepted an invoice email for this pack and address. Check with the client before any further send.");

  let supersedes = null;
  const unresolved = attempts.filter(row => UNRESOLVED.has(row.status) && !attempts.some(other => other.supersedes === row.id));
  if (resendOf) {
    const target = unresolved.find(row => row.id === resendOf);
    if (!target || target.recovery?.outcome !== "provider_not_accepted" || actor.role !== roles.ADMIN) {
      throw err(403, "INVOICE_EMAIL_RECOVERY_REQUIRED", "Only Admin may resend after recording evidence that the mail server did not accept the earlier attempt.");
    }
    if (inFlight.has(target.id)) throw err(409, "SEND_IN_PROGRESS", "The earlier email attempt is still running.");
    if (typeof resendReason !== "string" || resendReason.trim().length < 10) throw err(400, "RESEND_REASON_REQUIRED", "Explain why the email must be sent again (at least 10 characters).");
    if (unresolved.some(row => row.id !== target.id)) throw err(409, "SEND_OUTCOME_UNRESOLVED", "Resolve the other open email attempt before resending.");
    supersedes = target.id;
  } else if (unresolved.length) {
    const blocker = unresolved[0];
    throw err(409, "SEND_OUTCOME_UNRESOLVED", "An earlier email may have reached the client. Admin must check the sent mailbox and record the outcome before another send.", { evidence_id: blocker.id, status: blocker.status });
  }
  if (pack.status !== "Invoice_Recorded" && !supersedes) throw err(409, "INVOICE_NOT_READY", "Record the Pastel invoice before sending it to the client.");
  if (inFlight.has(`${packId}|${recipient}`)) throw err(409, "SEND_IN_PROGRESS", "An invoice email for this client is already being prepared.");
  const attemptNumber = Math.max(0, ...attempts.filter(row => row.idempotency_key_hash === keyHash).map(row => row.attempt_number || 1)) + 1;
  let row;
  try {
    row = recordSystemCommunicationEvidence({
      entityType: "invoice_pack", entityId: packId, channel: config.dryRun ? "orac_system_dry_run" : "direct_smtp",
      recipientEmail: recipient, recipientName: "Client", subject,
      notes: config.dryRun ? "Test-mode invoice email; no external message was transmitted." : "Invoice and signed Job Card evidence email attempt. Provider outcome pending.",
      sentAt: null, recordedBy: actor.id, status: "send_attempted", transportMode: config.dryRun ? "dry-run" : "live-smtp",
      templateVersion: "invoice-pack-v1",
      extra: { send_kind: SEND_KIND, attempt_number: attemptNumber, idempotency_key_hash: keyHash, document_content_hash: pack.content_hash, attachment_manifest_hash: manifestHash, document_reference: invoice.invoice_number, ...(supersedes ? { supersedes, resend_reason: resendReason.trim().slice(0, 300) } : {}) },
      auditAction: "INVOICE_PACK_EMAIL_SEND_ATTEMPTED", store, db
    });
  } catch (cause) {
    throw err(503, "AUDIT_UNAVAILABLE_NOT_SENT", `The send could not be recorded, so no email was sent. (${sanitizeAuditText(cause.message).slice(0, 120)})`);
  }

  if (!config.dryRun && checkpointWrite && !deps.sendEmail) {
    const expectedPackHash = pack.content_hash;
    const expectedInvoice = { id: invoice.id, invoice_number: invoice.invoice_number, invoice_file_id: invoice.invoice_file_id };
    try {
      db = await checkpointWrite();
      pack = (db.invoice_packs || []).find(item => item.id === packId);
      row = sendRows(db, packId).find(entry => entry.id === row.id);
      const currentInvoice = (db.invoices || []).find(item => item.id === expectedInvoice.id);
      if (!pack || !row || row.status !== "send_attempted" || row.recovery) throw new Error("Saved reservation is unavailable.");
      if (pack.status !== "Invoice_Recorded" || pack.content_hash !== expectedPackHash ||
          !currentInvoice || currentInvoice.invoice_number !== expectedInvoice.invoice_number || currentInvoice.invoice_file_id !== expectedInvoice.invoice_file_id) {
        try {
          transitionCommunicationEvidence({ evidence: row, toStatus: "send_failed",
            patch: { failure_reason: "The invoice pack changed while the send reservation was saved.", notes: "No email was sent because the invoice or evidence changed before transport." },
            actorId: actor.id, auditAction: "INVOICE_PACK_EMAIL_REFUSED_STALE", store, db });
        } catch { row.audit_gap = "audit write failed while recording a stale invoice email reservation"; }
        const stale = err(409, "PACK_CHANGED", "The invoice or signed evidence changed before sending. Review the pack and prepare a new message; no email was sent.");
        stale.saveSendOutcome = Boolean(row.audit_gap);
        throw stale;
      }
    } catch (cause) {
      if (cause?.code === "PACK_CHANGED") throw cause;
      throw err(503, "SEND_RESERVATION_UNAVAILABLE", "The send reservation could not be verified. No email was sent by this request.");
    }
  }

  const flightKey = `${packId}|${recipient}`;
  inFlight.add(flightKey);
  inFlight.add(row.id);
  let sendResult;
  try {
    sendResult = await (deps.sendEmail || sendEmail)({
      purpose: "invoice-pack", to: recipient, toName: "Client", subject, body,
      attachments
    });
  } catch (cause) {
    inFlight.delete(flightKey); inFlight.delete(row.id);
    const live = !config.dryRun;
    const uncertain = live && (cause?.outcomeUncertain === true || (cause?.outcomeUncertain === undefined && cause?.status === undefined));
    let auditGap = false;
    try {
      transitionCommunicationEvidence({ evidence: row, toStatus: uncertain ? "send_uncertain" : "send_failed",
        patch: { failure_reason: sanitizeAuditText(cause?.message || "Mail send failed").slice(0, 300), notes: uncertain ? "The connection ended after the email was submitted. It may have reached the client; Admin must check the sent mailbox before any retry." : "The mail server did not accept the invoice email." },
        actorId: actor.id, auditAction: uncertain ? "INVOICE_PACK_EMAIL_SEND_UNCERTAIN" : "INVOICE_PACK_EMAIL_SEND_FAILED", store, db });
    } catch {
      auditGap = true; row.audit_gap = "audit write failed while recording the send outcome";
    }
    const failure = uncertain
      ? err(502, "SEND_OUTCOME_UNCERTAIN", "The email may have reached the client. Do not send it again until Admin checks the sent mailbox and records the result.", { evidence_id: row.id })
      : err(cause?.status || 502, cause?.code || "INVOICE_EMAIL_SEND_FAILED", sanitizeAuditText(cause?.message || "Invoice email could not be sent."));
    failure.saveSendOutcome = !auditGap;
    throw failure;
  }
  inFlight.delete(flightKey); inFlight.delete(row.id);

  const live = sendResult.mode === "live-smtp";
  const at = sendResult.timestamp || new Date().toISOString();
  try {
    transitionCommunicationEvidence({ evidence: row, toStatus: live ? "accepted" : "dry-run",
      patch: { transport_mode: live ? "live-smtp" : "dry-run", channel: live ? "direct_smtp" : "orac_system_dry_run", sent_at: at, accepted_at: live ? at : null, message_id_header: sendResult.messageId || null,
        notes: live ? "SMTP provider accepted the invoice, signed Timesheets and work summary. Client mailbox delivery is not confirmed." : "Test mode completed; no email left ORAC." },
      actorId: actor.id, auditAction: live ? "INVOICE_PACK_EMAIL_SEND_ACCEPTED" : "INVOICE_PACK_EMAIL_DRY_RUN_RECORDED", store, db });
  } catch {
    row.audit_gap = "audit write failed after email transport completed";
    const failure = err(500, "AUDIT_FAILED_AFTER_SEND", live ? "The mail server accepted the email, but ORAC could not finish its audit. Do not send it again; Admin must review the evidence." : "Test mode completed, but ORAC could not finish its audit.", { evidence_id: row.id });
    failure.saveSendOutcome = true;
    throw failure;
  }

  if (live) {
    const before = { status: pack.status, sent_at: pack.sent_at || null };
    pack.status = "With_Client";
    pack.sent_at = at;
    pack.delivery_record = { reference: sendResult.messageId || row.id, channel: "direct_smtp", send_evidence_id: row.id, recorded_by: actor.id, recorded_at: at };
    try {
      store.audit(db, actor, "invoice_pack", pack.id, "INVOICE_PACK_EMAIL_ACCEPTED", before,
        { status: pack.status, sent_at: pack.sent_at, delivery_channel: "direct_smtp", evidence_id: row.id });
    } catch {
      row.audit_gap = "invoice-pack delivery transition could not be audited";
      const failure = err(500, "PACK_AUDIT_FAILED_AFTER_SEND", "The mail server accepted the email, but the invoice-pack audit failed. Do not send it again; Admin must review it.", { evidence_id: row.id });
      failure.saveSendOutcome = true;
      throw failure;
    }
  }
  return resultFromRow(row, pack, false);
}

export function resolveInvoicePackEmail({ packId, evidenceId, outcome, note, actor, store, db }) {
  if (!actor?.id || actor.role !== roles.ADMIN || actor.is_active === false) throw err(403, "MAIL_RECOVERY_ADMIN_REQUIRED", "An active Admin account is required.");
  const description = typeof note === "string" ? note.trim() : "";
  if (!["receipt_confirmed", "provider_not_accepted"].includes(outcome) || description.length < 10 || description.length > 500) {
    throw err(400, "MAIL_RECOVERY_EVIDENCE_REQUIRED", "Choose a verified outcome and describe the evidence in 10–500 characters.");
  }
  const rows = sendRows(db, packId);
  const row = rows.find(item => item.id === evidenceId && item.transport_mode === "live-smtp");
  if (!row || !UNRESOLVED.has(row.status) || row.recovery || rows.some(item => item.supersedes === row.id)) throw err(409, "MAIL_RECOVERY_NOT_OPEN", "This email attempt is no longer open for recovery.");
  const created = Date.parse(row.recorded_at);
  if (inFlight.has(row.id) || (row.status === "send_attempted" && (!Number.isFinite(created) || Date.now() - created < 60_000))) {
    throw err(409, "SEND_IN_PROGRESS", "Wait at least one minute after the attempt and check the sent mailbox before recording an outcome.");
  }
  const recovery = { outcome, note: sanitizeAuditText(description), recorded_by: actor.id, recorded_at: new Date().toISOString() };
  store.audit(db, actor, "communication_evidence", row.id, "INVOICE_PACK_EMAIL_RECOVERY_RECORDED", null, { pack_id: packId, outcome });
  row.recovery = recovery;
  if (outcome === "receipt_confirmed") {
    const pack = (db.invoice_packs || []).find(item => item.id === packId);
    if (pack && pack.status === "Invoice_Recorded") {
      const before = { status: pack.status, sent_at: pack.sent_at || null };
      pack.status = "With_Client";
      pack.sent_at = recovery.recorded_at;
      pack.delivery_record = { reference: row.message_id_header || row.id, channel: "direct_smtp", send_evidence_id: row.id, recorded_by: actor.id, recorded_at: recovery.recorded_at, receipt_confirmed_by: actor.id };
      try {
        store.audit(db, actor, "invoice_pack", pack.id, "INVOICE_PACK_EMAIL_RECEIPT_CONFIRMED", before, { status: pack.status, delivery_channel: "direct_smtp", evidence_id: row.id });
      } catch {
        row.audit_gap = "receipt-confirmed pack transition could not be audited";
        const failure = err(500, "PACK_AUDIT_FAILED_AFTER_RECEIPT", "Client receipt was confirmed, but the invoice-pack audit failed. Admin must review the record.", { evidence_id: row.id });
        failure.saveSendOutcome = true;
        throw failure;
      }
    }
  }
  return { evidence_id: row.id, recovery };
}