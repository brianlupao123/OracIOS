import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import express from "express";
import { createPayslipEmailHandlers } from "../src/controllers/payslipEmailController.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { listPayslipDeliveries, reconcilePayslipDelivery } from "../src/controllers/payslipEmailReconciliationController.js";
import { persistenceMiddleware } from "../src/persistenceMiddleware.js";
import { payslipKeyring, sealIssuedPayslip } from "../src/payslipIssuance.js";
import { payslipReference, protectedPayslipPdf } from "../src/protectedPayslipPdf.js";
import { buildMimeMessage } from "../src/services/communicationTransportService.js";
import { createStore } from "../src/store.js";

test("verified worker receives only the exact issued PDF and ambiguous attempts cannot be duplicated", {
  skip: process.env.ORAC_TEST_PROTECTED_PAYSLIP_PDF !== "1"
}, async () => {
  process.env.ORAC_PAYSLIP_ISSUANCE_ACTIVE_KEY = "test";
  process.env.ORAC_PAYSLIP_ISSUANCE_KEYS = JSON.stringify({ test: "ab".repeat(32) });
  const worker = { id: "fictional-worker", email: "worker@example.invalid", role: "Human Resources", employee_code: "FIXTURE", is_active: true };
  const admin = { id: "fictional-admin", role: "Admin", is_active: true };
  const finance = { id: "fictional-finance", role: "Finance", is_active: true };
  const row = { worker_id: worker.id, employee_code: "FIXTURE", gross_minor: 52500, deductions_minor: 5000, net_minor: 47500 };
  const first = {
    id: "first", period_start: "2026-11-01", period_end: "2026-11-30",
    currency: "USD", source_reference: "test", source_revision: 1,
    approved_at: "2026-12-04T00:00:00Z", status: "approved", rows: [row]
  };
  const second = { ...first, id: "second", period_start: "2026-12-01", period_end: "2026-12-31" };
  const password = "fictional-pdf-password-only";
  const documents = [];
  for (const batch of [first, second]) {
    const bytes = await protectedPayslipPdf(batch, row, { name: "Fictional ORAC" }, password);
    documents.push(sealIssuedPayslip({
      batchId: batch.id, workerId: worker.id, reference: payslipReference(batch, row),
      bytes, password, keyring: payslipKeyring()
    }));
  }
  const directory = await mkdtemp(join(tmpdir(), "orac-payslip-email-"));
  const dbFile = join(directory, "fixture.json");
  let server;
  try {
    await writeFile(dbFile, JSON.stringify({ users: [worker, admin, finance], payslip_import_batches: [first, second],
      payslip_issued_documents: documents }));
    const captured = [];
    let clock = Date.parse("2026-12-10T00:00:00Z");
    let enabled = false;
    let uncertain = false;
    const email = createPayslipEmailHandlers({
      ready: () => enabled, now: () => clock, allowed: (email) => email === worker.email,
      transmit: async (message) => {
        assert.equal(message.purpose, "protected-payslip");
        // A live side effect is allowed only after the reservation reached the store.
        const persisted = JSON.parse(await readFile(dbFile, "utf8"));
        if (message.attachments?.length) {
          assert.ok(persisted.payslip_email_deliveries.some((item) => item.status === "reserved"));
        } else {
          assert.equal(persisted.payslip_email_contacts[0].challenge_hash, null);
        }
        captured.push(message);
        if (uncertain && message.attachments?.length) throw new Error("Provider reply lost");
        return { success: true, mode: "live-smtp", messageId: message.messageId || "<fictional@orac.test>" };
      }
    });

    const app = express();
    app.use(express.json());
    app.use("/api", persistenceMiddleware(createStore(dbFile)), (req, _res, next) => {
      req.user = { id: req.get("x-fixture-user") };
      next();
    });
    app.get("/api/mail", email.status);
    app.post("/api/mail/request", email.requestCode);
    app.post("/api/mail/verify", email.verifyCode);
    app.post("/api/mail/:id/send", email.send);
    app.get("/api/mail/review", listPayslipDeliveries);
    app.post("/api/mail/:id/reconcile", reconcilePayslipDelivery);
    app.use(errorHandler);
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = "http://127.0.0.1:" + server.address().port + "/api/mail";
    async function call(suffix, body, id = worker.id) {
      const response = await fetch(origin + suffix, {
        method: body ? "POST" : "GET",
        headers: { "Content-Type": "application/json", "x-fixture-user": id },
        body: body ? JSON.stringify(body) : undefined
      });
      assert.equal(response.headers.get("cache-control"), "no-store");
      return { status: response.status, ...(await response.json()) };
    }

    assert.equal((await call("/request", {})).status, 503);
    assert.equal(captured.length, 0);
    enabled = true;
    assert.equal((await call("/request", {}, admin.id)).status, 403);
    assert.equal((await call("/first/send", {})).status, 403);
    assert.equal((await call("/request", { to: "other@example.invalid" })).status, 200);
    assert.equal(captured[0].to, worker.email);
    const code = captured[0].body.match(/\b\d{8}\b/)[0];
    assert.equal(captured[0].attachments, undefined);
    assert.equal((await call("/request", {})).status, 429);
    assert.equal((await call("/verify", { code: code === "99999999" ? "00000000" : "99999999" })).status, 422);
    assert.equal((await call("/verify", { code })).data.verified, true);
    assert.equal((await call("/verify", { code })).status, 409);

    const deliveries = await Promise.all([
      call("/first/send", { to: "other@example.invalid" }), call("/first/send", {})
    ]);
    assert.ok(deliveries.every(({ data }) => data.status === "provider_accepted"));
    assert.equal(captured.length, 2);
    const message = captured[1];
    assert.equal(message.to, worker.email);
    assert.deepEqual(message.attachments[0].content, Buffer.from(documents[0].pdf_base64, "base64"));
    const envelope = buildMimeMessage({ ...message, from: "orac@example.invalid", toName: "" }).payload;
    assert.ok(envelope.includes("Message-ID: " + message.messageId));
    assert.equal(envelope.includes(password), false);
    assert.equal(envelope.includes(code), false);

    uncertain = true;
    assert.equal((await call("/second/send", {})).data.status, "held");
    assert.equal((await call("/second/send", {})).data.status, "held");
    assert.equal(captured.length, 3);

    assert.equal((await call("/review", undefined, worker.id)).status, 403);
    const review = await call("/review", undefined, finance.id);
    const held = review.data.find((item) => item.status === "held");
    const accepted = review.data.find((item) => item.status === "provider_accepted");
    assert.equal(held.message_id, captured[2].messageId);
    assert.equal(held.recipient_email, undefined);
    assert.equal(held.pdf_sha256, undefined);
    const deny = { outcome: "provider_not_accepted", provider_reference: "fictional-provider-case-2" };
    assert.equal((await call("/" + held.id + "/reconcile", deny, admin.id)).status, 403);
    assert.equal((await call("/" + accepted.id + "/reconcile", deny, finance.id)).status, 409);
    assert.equal((await call("/" + held.id + "/reconcile", { ...deny, provider_reference: "" }, finance.id)).status, 422);
    const recorded = await call("/" + held.id + "/reconcile", deny, finance.id);
    assert.equal(recorded.data.status, "provider_not_accepted");
    assert.deepEqual(await call("/" + held.id + "/reconcile", deny, finance.id), recorded);
    assert.equal((await call("/" + held.id + "/reconcile", { ...deny, outcome: "receipt_confirmed" }, finance.id)).status, 409);

    uncertain = false;
    const retried = await Promise.all([call("/second/send", {}), call("/second/send", {})]);
    assert.ok(retried.every(({ data }) => data.status === "provider_accepted"));
    assert.equal(captured.length, 4);
    assert.notEqual(captured[3].messageId, held.message_id);
    assert.deepEqual(captured[3].attachments[0].content, captured[2].attachments[0].content);

    const disk = JSON.parse(await readFile(dbFile, "utf8"));
    assert.equal(disk.payslip_email_deliveries.length, 3);
    assert.equal(disk.payslip_email_deliveries[2].retry_of, held.id);
    assert.equal(disk.audit_logs.filter((event) => event.action === "PAYSLIP_EMAIL_RECONCILED").length, 1);
    disk.payslip_email_deliveries.push(
      { id: "fresh-reservation", status: "reserved", requested_at: new Date().toISOString() },
      { id: "interrupted-reservation", status: "reserved", requested_at: new Date(Date.now() - 180000).toISOString() }
    );
    await writeFile(dbFile, JSON.stringify(disk));
    assert.equal((await call("/fresh-reservation/reconcile", deny, finance.id)).status, 409);
    const receipt = { outcome: "receipt_confirmed", provider_reference: "fictional-inbox-evidence" };
    assert.equal((await call("/interrupted-reservation/reconcile", receipt, finance.id)).data.status, "receipt_confirmed");
    const updated = JSON.parse(await readFile(dbFile, "utf8"));
    Object.assign(disk, updated);
    assert.ok(!JSON.stringify(disk.audit_logs).includes(worker.email));
    disk.users.find(({ id }) => id === worker.id).session_epoch = 1;
    await writeFile(dbFile, JSON.stringify(disk));
    assert.equal((await call("")).data.verified, false);
    assert.equal((await call("/first/send", {})).status, 403);
    clock += 3 * 60_000;
    assert.equal((await call("/request", {})).status, 200);
    const expired = captured.at(-1).body.match(/\b\d{8}\b/)[0];
    clock += 11 * 60_000;
    assert.equal((await call("/verify", { code: expired })).status, 409);
  } finally {
    if (server) await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    await unlink(dbFile);
    await rmdir(directory);
  }
});
