import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { roles } from "../src/permissions.js";
import { getTransportConfig } from "../src/services/communicationTransportService.js";
import { invoicePackRecipientOptions, resolveInvoicePackEmail, sendInvoicePackEmail } from "../src/services/invoicePackEmailService.js";

const ALLOWED = "billing@fictional-mine.org";
const PDF = Buffer.from("%PDF-1.4\nORAC fictional invoice evidence\n%%EOF");
const attachments = [
  { filename: "Invoice-IN-FX-001.pdf", contentType: "application/pdf", content: PDF },
  { filename: "Signed-Timesheet-1.pdf", contentType: "application/pdf", content: PDF },
  { filename: "Work-and-materials.pdf", contentType: "application/pdf", content: PDF }
];
const SALES = { id: "u_sales_fx", role: roles.SALES, is_active: true };
const ADMIN = { id: "u_admin_fx", role: roles.ADMIN, is_active: true };

function fixture() {
  return {
    clients: [{ id: "client_fx", name: "Fictional Mine", contact_email: ALLOWED }],
    users: [SALES, ADMIN], communication_evidence: [],
    invoice_packs: [{ id: "pack_fx_001", reference: "JOB-FX-001-P1", status: "Invoice_Recorded", client_id: "client_fx", content_hash: "fx-pack-hash", content: { quotation: { number: "QT-FX-001" } }, delivery_record: null }],
    invoices: [{ id: "invoice_fx_001", invoice_pack_id: "pack_fx_001", client_id: "client_fx", invoice_number: "IN-FX-001" }],
    audit_logs: []
  };
}
function makeStore({ failOn = [] } = {}) {
  return { audit(db, actor, collection, entityId, action, before, after) {
    if (failOn.includes(action)) throw new Error("fictional audit store failure");
    db.audit_logs.push({ actor_id: actor?.id, collection, entity_id: entityId, action, before, after });
  } };
}
function args(db, store, extra = {}) {
  return { packId: "pack_fx_001", recipientEmail: ALLOWED, idempotencyKey: "request_fx_0001", attachments, invoice: db.invoices[0], pack: db.invoice_packs[0], actor: SALES, store, db, ...extra };
}
function setLive() {
  process.env.CONTROLLED_RECIPIENT_ALLOWLIST = ALLOWED;
  process.env.COMMUNICATIONS_DRY_RUN = "false";
  process.env.ORAC_INVOICE_EMAIL_ENABLED = "true";
}

const originalEnv = { ...process.env };
beforeEach(() => { process.env = { ...originalEnv }; process.env.CONTROLLED_RECIPIENT_ALLOWLIST = ALLOWED; });
afterEach(() => { process.env = { ...originalEnv }; });

test("invoice email is dry-run unless both invoice opt-in and global live-mail setting are enabled", async () => {
  process.env.COMMUNICATIONS_DRY_RUN = "false";
  delete process.env.ORAC_INVOICE_EMAIL_ENABLED;
  assert.equal(getTransportConfig("invoice-pack").dryRun, true);
  process.env.ORAC_INVOICE_EMAIL_ENABLED = "true";
  process.env.COMMUNICATIONS_DRY_RUN = "true";
  assert.equal(getTransportConfig("invoice-pack").dryRun, true);
  process.env.COMMUNICATIONS_DRY_RUN = "false";
  assert.equal(getTransportConfig("invoice-pack").dryRun, false);
});

test("test mode records attachments and leaves the invoice pack awaiting external delivery", async () => {
  process.env.COMMUNICATIONS_DRY_RUN = "false";
  delete process.env.ORAC_INVOICE_EMAIL_ENABLED;
  const db = fixture(); const store = makeStore();
  const options = invoicePackRecipientOptions(db, db.invoice_packs[0]);
  assert.deepEqual(options.recipients.map(item => item.email), [ALLOWED]);
  const result = await sendInvoicePackEmail(args(db, store));
  assert.deepEqual([result.mode, result.status, result.recipient_receipt], ["dry-run", "dry_run", "not_recorded"]);
  assert.equal(db.invoice_packs[0].status, "Invoice_Recorded");
  assert.equal(db.invoice_packs[0].delivery_record, null);
  assert.equal(db.communication_evidence[0].status, "dry-run");
  assert.ok(db.audit_logs.some(row => row.action === "INVOICE_PACK_EMAIL_DRY_RUN_RECORDED"));
});

test("provider acceptance is idempotent and moves the pack to waiting for client response", async () => {
  setLive();
  const db = fixture(); const store = makeStore(); const calls = [];
  const transmit = async message => { calls.push(message); return { mode: "live-smtp", messageId: "<fx-1@orac.system>", timestamp: "2026-12-16T10:00:00.000Z" }; };
  const first = await sendInvoicePackEmail(args(db, store, { deps: { sendEmail: transmit }, checkpointWrite: async () => db }));
  assert.deepEqual([first.status, first.mode, first.replayed, calls.length], ["accepted", "live-smtp", false, 1]);
  assert.deepEqual([db.invoice_packs[0].status, db.invoice_packs[0].delivery_record.channel], ["With_Client", "direct_smtp"]);
  assert.equal(db.communication_evidence[0].status, "accepted");
  const again = await sendInvoicePackEmail(args(db, store, { deps: { sendEmail: transmit }, checkpointWrite: async () => db }));
  assert.equal(again.replayed, true);
  assert.equal(calls.length, 1);
  await assert.rejects(sendInvoicePackEmail(args(db, store, { idempotencyKey: "request_fx_0002", deps: { sendEmail: transmit }, checkpointWrite: async () => db })), { code: "INVOICE_EMAIL_ALREADY_ACCEPTED" });
});

test("uncertain SMTP result blocks retries until Admin records checked non-acceptance", async () => {
  setLive();
  const db = fixture(); const store = makeStore(); let calls = 0;
  const uncertain = async () => { calls++; throw Object.assign(new Error("connection dropped after DATA"), { outcomeUncertain: true }); };
  await assert.rejects(sendInvoicePackEmail(args(db, store, { deps: { sendEmail: uncertain }, checkpointWrite: async () => db })), { code: "SEND_OUTCOME_UNCERTAIN" });
  const attempt = db.communication_evidence[0];
  assert.equal(attempt.status, "send_uncertain");
  await assert.rejects(sendInvoicePackEmail(args(db, store, { deps: { sendEmail: uncertain }, checkpointWrite: async () => db })), { code: "SEND_OUTCOME_UNRESOLVED" });
  assert.equal(calls, 1);
  attempt.recorded_at = new Date(Date.now() - 120_000).toISOString();
  resolveInvoicePackEmail({ packId: "pack_fx_001", evidenceId: attempt.id, outcome: "provider_not_accepted", note: "Checked company sent items; message is absent.", actor: ADMIN, store, db });
  const accepted = await sendInvoicePackEmail(args(db, store, { idempotencyKey: "request_fx_0002", resendOf: attempt.id, resendReason: "Admin checked that the provider did not accept the first email.", actor: ADMIN, deps: { sendEmail: async () => ({ mode: "live-smtp", messageId: "<fx-2@orac.system>", timestamp: new Date().toISOString() }) }, checkpointWrite: async () => db }));
  assert.equal(accepted.status, "accepted");
  assert.equal(db.communication_evidence.filter(row => row.send_kind === "invoice_pack_email").length, 2);
});

test("Admin may record receipt after checking evidence and the pack moves to the client", () => {
  setLive();
  const db = fixture(); const store = makeStore();
  const row = { id: "evidence_fx_001", entity_type: "invoice_pack", entity_id: "pack_fx_001", send_kind: "invoice_pack_email", transport_mode: "live-smtp", status: "send_uncertain", recipient_email: ALLOWED, recorded_at: new Date(Date.now() - 120_000).toISOString(), message_id_header: "<fx-3@orac.system>" };
  db.communication_evidence.push(row);
  const result = resolveInvoicePackEmail({ packId: "pack_fx_001", evidenceId: row.id, outcome: "receipt_confirmed", note: "Client replied confirming invoice pack receipt.", actor: ADMIN, store, db });
  assert.equal(result.recovery.outcome, "receipt_confirmed");
  assert.deepEqual([db.invoice_packs[0].status, db.invoice_packs[0].delivery_record.receipt_confirmed_by], ["With_Client", ADMIN.id]);
  assert.throws(() => resolveInvoicePackEmail({ packId: "pack_fx_001", evidenceId: row.id, outcome: "provider_not_accepted", note: "Try again later.", actor: SALES, store, db }), { code: "MAIL_RECOVERY_ADMIN_REQUIRED" });
});

test("unrelated recipient and role are refused before the mail transport", async () => {
  setLive();
  const db = fixture(); const store = makeStore(); let calls = 0;
  const transmit = async () => { calls++; return { mode: "live-smtp", messageId: "<never@orac.system>" }; };
  await assert.rejects(sendInvoicePackEmail(args(db, store, { recipientEmail: "other@fictional-mine.test", deps: { sendEmail: transmit } })), { code: "RECIPIENT_NOT_ALLOWED" });
  await assert.rejects(sendInvoicePackEmail(args(db, store, { actor: { id: "u_fin_fx", role: roles.FINANCE }, deps: { sendEmail: transmit } })), { status: 403 });
  assert.equal(calls, 0);
});