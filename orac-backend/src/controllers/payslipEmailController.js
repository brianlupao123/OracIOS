import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { requirePermission } from "../permissions.js";
import { payslipBatchStatus } from "../payslipImport.js";
import { openIssuedPayslip, payslipKeyring } from "../payslipIssuance.js";
import { getTransportConfig, isRecipientPermitted, normalizeEmail, sendEmail } from "../services/communicationTransportService.js";

import { effectivePayslipDeliveryStatus } from "./payslipEmailReconciliationController.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const MAX_CODE_TRIES = 5;
const VERIFIED_TTL = 30 * DAY;

function isConfigured() {
  const config = getTransportConfig();
  return process.env.ORAC_PAYSLIP_EMAIL_ENABLED === "true" && config.isConfigured;
}

function actorFor(req, res) {
  res.set("Cache-Control", "no-store");
  const actor = req.db.users.find((user) => user.id === req.user?.id);
  requirePermission(actor, "viewOwnPayslips");
  return actor;
}

function response(res, status, message) {
  return res.status(status).json({ success: false, message });
}

function unavailable(res) {
  return response(res, 503, "Protected payslip email is unavailable.");
}

function linkedIdentity(actor) {
  return [actor.id, normalizeEmail(actor.email), actor.session_epoch ?? 0];
}

function sameIdentity(record, actor) {
  const [id, address, version] = linkedIdentity(actor);
  return record?.worker_id === id && record.email === address && record.session_version === version;
}

function isVerified(record, actor, now) {
  return sameIdentity(record, actor) && Number(record.verified_at) > now - VERIFIED_TTL;
}

function codeDigest(key, record, code) {
  return createHmac("sha256", key)
    .update(JSON.stringify(["orac-payslip-mail-code-v1", record.challenge_id, record.worker_id, record.email, code]))
    .digest();
}

function mailTarget(req, actor, now) {
  const contact = (req.db.payslip_email_contacts || []).find((item) => item.worker_id === actor.id);
  const records = req.db.payslip_import_batches || [];
  const batch = records.find(({ id }) => id === req.params.id);
  const issued = (req.db.payslip_issued_documents || [])
    .find((item) => item.batch_id === batch?.id && item.worker_id === actor.id);
  return {
    issued: batch && payslipBatchStatus(batch, records) === "approved" ? issued : null,
    recipient: isVerified(contact, actor, now) ? contact.email : null
  };
}

const acceptedByProvider = (result) => result?.success === true && result.mode === "live-smtp";

export function createPayslipEmailHandlers({
  transmit = sendEmail, ready = isConfigured, allowed = isRecipientPermitted, now = Date.now
} = {}) {
  function status(req, res) {
    const actor = actorFor(req, res);
    const contact = (req.db.payslip_email_contacts || []).find((item) => item.worker_id === actor.id);
    const expired = !sameIdentity(contact, actor) || contact.expires_at <= now();
    return res.json({ success: true, data: {
      available: ready() && Boolean(payslipKeyring()) && allowed(normalizeEmail(actor.email)),
      verified: isVerified(contact, actor, now()),
      awaiting_code: !expired && Boolean(contact.challenge_hash) && contact.attempts < MAX_CODE_TRIES
    } });
  }

  async function requestCode(req, res) {
    const actor = actorFor(req, res);
    const ring = payslipKeyring();
    const [workerId, email, sessionVersion] = linkedIdentity(actor);
    if (!ready() || !ring || !email || !allowed(email) || !req.checkpointWrite) return unavailable(res);
    const contacts = req.db.payslip_email_contacts ??= [];
    const previous = contacts.find((item) => item.worker_id === workerId);
    const time = now();
    if (isVerified(previous, actor, time)) return res.json({ success: true, data: { verified: true } });

    const requests = (previous?.requests || []).filter((timestamp) => timestamp > time - DAY);
    if (requests.length >= 5 || requests.some((timestamp) => timestamp > time - 2 * MINUTE)) {
      return response(res, 429, "Wait before requesting another verification code.");
    }

    const code = String(randomInt(100000000)).padStart(8, "0");
    const contact = {
      worker_id: workerId, email, session_version: sessionVersion,
      requests: [...requests, time], challenge_id: randomUUID(), expires_at: time + 10 * MINUTE,
      attempts: 0, key_id: ring.active, verified_at: null, challenge_hash: null
    };
    if (previous) contacts.splice(contacts.indexOf(previous), 1, contact);
    else contacts.push(contact);
    let persisted;
    try {
      const fresh = await req.checkpointWrite();
      persisted = (fresh.payslip_email_contacts || []).find((item) => item.challenge_id === contact.challenge_id);
      const currentActor = fresh.users.find((user) => user.id === workerId);
      if (!persisted || !currentActor?.is_active || currentActor.role !== actor.role || !sameIdentity(persisted, currentActor) ||
          !ready() || !allowed(email)) return unavailable(res);
      const result = await transmit({
        to: email, subject: "ORAC payslip email verification",
        body: "Your ORAC verification code is " + code + ". Enter it in your signed-in Documents page within 10 minutes.",
        purpose: "protected-payslip"
      });
      if (!acceptedByProvider(result)) return unavailable(res);
    } catch {
      return unavailable(res);
    }
    persisted.challenge_hash = codeDigest(ring.keys.get(contact.key_id), contact, code).toString("hex");
    return res.json({ success: true, data: { verified: false, awaiting_code: true } });
  }

  function verifyCode(req, res) {
    const actor = actorFor(req, res);
    const ring = payslipKeyring();
    if (!ready() || !ring || !allowed(normalizeEmail(actor.email))) return unavailable(res);
    const contact = (req.db.payslip_email_contacts || []).find((item) => item.worker_id === actor.id);
    if (!sameIdentity(contact, actor) || !contact.challenge_hash ||
        contact.expires_at <= now() || contact.attempts >= MAX_CODE_TRIES) {
      return response(res, 409, "Request a new verification code.");
    }
    const key = ring.keys.get(contact.key_id);
    if (!key) return unavailable(res);
    const code = req.body?.code;
    if (typeof code !== "string" || !/^\d{8}$/.test(code)) {
      return response(res, 422, "Enter the eight-digit verification code.");
    }
    const expected = Buffer.from(contact.challenge_hash, "hex");
    const actual = codeDigest(key, contact, code);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      contact.attempts++;
      req.persistOnFailure = true;
      return response(res, 422, "That verification code is incorrect.");
    }
    contact.challenge_hash = null;
    contact.verified_at = now();
    req.store.audit(req.db, actor, "payslip_email_contact", actor.id, "PAYSLIP_EMAIL_VERIFIED", null, null);
    return res.json({ success: true, data: { verified: true } });
  }

  async function send(req, res) {
    const actor = actorFor(req, res);
    const ring = payslipKeyring();
    if (!ready() || !ring || !req.checkpointWrite) return unavailable(res);
    const { issued, recipient } = mailTarget(req, actor, now());
    if (!issued) return response(res, 404, "Prepare your current payslip before requesting email.");
    if (!recipient || !allowed(recipient)) return response(res, 403, "Verify your approved account email before requesting delivery.");
    let bytes;
    try {
      ({ bytes } = openIssuedPayslip(issued, ring));
      if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-")) || !/\/Encrypt\s+\d+\s+\d+\s+R/.test(bytes.toString("latin1"))) {
        return unavailable(res);
      }
    } catch {
      return unavailable(res);
    }

    const deliveries = req.db.payslip_email_deliveries ??= [];
    const prior = deliveries.findLast((item) => item.worker_id === actor.id && item.batch_id === issued.batch_id);
    if (prior && effectivePayslipDeliveryStatus(prior) !== "provider_not_accepted") {
      return res.json({ success: true, data: { status: effectivePayslipDeliveryStatus(prior) } });
    }
    const id = randomUUID();
    const intent = {
      id, batch_id: issued.batch_id, worker_id: actor.id, pdf_sha256: issued.sha256,
      payroll_reference: issued.reference, message_id: `<${id}@orac.system>`, retry_of: prior?.id || null,
      status: "reserved", requested_at: new Date(now()).toISOString()
    };
    deliveries.push(intent);
    req.store.audit(req.db, actor, "payslip_email_delivery", intent.id, "PAYSLIP_EMAIL_RESERVED", null, {
      batch_id: issued.batch_id
    });

    let saved;
    try {
      const fresh = await req.checkpointWrite();
      saved = (fresh.payslip_email_deliveries || []).find((item) => item.id === intent.id);
      if (!saved || saved.status !== "reserved" || saved.reconciliation) return unavailable(res);
      const currentActor = fresh.users.find((item) => item.id === actor.id);
      const current = currentActor && mailTarget(req, currentActor, now());
      if (!currentActor?.is_active || currentActor.role !== actor.role ||
          current?.recipient !== recipient || current.issued?.sha256 !== intent.pdf_sha256 ||
          !ready() || !allowed(recipient)) {
        saved.status = "held";
      } else {
        const result = await transmit({
          to: recipient,
          subject: "Your protected ORAC payslip",
          messageId: intent.message_id,
          body: "Your password-protected payslip is attached. Sign in to ORAC and open Documents to reveal its password.",
          purpose: "protected-payslip",
          attachments: [{ filename: issued.reference + ".pdf", contentType: "application/pdf", content: bytes }]
        });
        saved.status = acceptedByProvider(result) && result.messageId === intent.message_id ? "provider_accepted" : "held";
      }
    } catch {
      if (!saved) return unavailable(res);
      saved.status = "held";
    }
    saved.updated_at = new Date(now()).toISOString();
    req.store.audit(req.db, actor, "payslip_email_delivery", intent.id, "PAYSLIP_EMAIL_OUTCOME", null, {
      status: saved.status
    });
    return res.json({ success: true, data: { status: saved.status } });
  }

  return { status, requestCode, verifyCode, send };
}

export const payslipEmail = createPayslipEmailHandlers();
