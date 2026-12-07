import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import express from "express";
import documentsRouter from "../src/modules/documents/routes.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { persistenceMiddleware } from "../src/persistenceMiddleware.js";
import { roles } from "../src/permissions.js";
import { createStore } from "../src/store.js";

const finance = { id: "payroll-test-finance", role: roles.FINANCE, is_active: true };
const reviewer = { id: "payroll-test-reviewer", role: roles.FINANCE, is_active: true };
const admin = { id: "payroll-test-admin", role: roles.ADMIN, is_active: true };
const worker = { id: "payroll-test-worker", role: roles.TECHNICIAN, employee_code: "FICTIONAL-011", is_active: true };
function fixture(overrides = {}) {
  const amounts = { gross_minor: 71000, deductions_minor: 6100, net_minor: 64900 };
  return {
    period_start: "2026-11-01",
    period_end: "2026-11-30",
    currency: "USD",
    source_reference: "FICTIONAL-SOURCE-01",
    source_revision: 1,
    control_totals: amounts,
    rows: [{ employee_code: worker.employee_code, ...amounts }],
    ...overrides
  };
}

let server;
let directory;
let path;
let url;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), "orac-payslip-save-"));
  path = join(directory, "fictional-payroll.json");
  await writeFile(path, JSON.stringify({ users: [finance, reviewer, admin, worker], audit_logs: [] }));
  const app = express();
  app.use(express.json());
  app.use("/api", persistenceMiddleware(createStore(path)), (req, _res, next) => {
    req.user = { id: req.get("x-fixture-actor") };
    next();
  }, documentsRouter);
  app.use(errorHandler);
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  url = "http://127.0.0.1:" + server.address().port + "/api/imports/payslips";
});

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  if (path) await unlink(path);
  if (directory) await rmdir(directory);
});

async function request(pathSuffix = "", body, id = finance.id) {
  const response = await fetch(url + pathSuffix, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", "x-fixture-actor": id },
    body: body ? JSON.stringify(body) : undefined
  });
  assert.equal(response.headers.get("cache-control"), "no-store");
  return { status: response.status, body: await response.json() };
}

async function previewHash(batch) {
  const result = await request("/preview", batch);
  assert.equal(result.status, 200);
  return result.body.data.preview_hash;
}

const read = async () => JSON.parse(await readFile(path, "utf8"));

test("preview attests to the worker binding and never saves the batch", async () => {
  const batch = fixture();
  const beforePreview = await readFile(path, "utf8");
  const hash = await previewHash(batch);
  assert.equal(await readFile(path, "utf8"), beforePreview);
  const stale = await request("", { batch: { ...batch, source_revision: 2 }, preview_hash: hash });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "PAYROLL_PREVIEW_CHANGED");
  const adminSave = await request("", { batch, preview_hash: hash }, admin.id);
  assert.equal(adminSave.status, 403);
  assert.equal((await request("", undefined, admin.id)).status, 403);
  assert.equal(await readFile(path, "utf8"), beforePreview);
});

test("simultaneous retries persist one immutable pending record and one sanitized audit event", async () => {
  const batch = fixture();
  const payload = { batch, preview_hash: await previewHash(batch) };
  const results = await Promise.all([request("", payload), request("", payload)]);
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 201]);
  assert.deepEqual(results[0].body.data, results[1].body.data);
  const shown = results[0].body.data;
  assert.equal(shown.status, "pending_review");
  assert.equal(shown.row_count, 1);
  assert.equal(shown.rows, undefined);
  const disk = await read();
  assert.equal(disk.payslip_import_batches.length, 1);
  assert.deepEqual(disk.payslip_import_batches[0].rows, [{ ...batch.rows[0], worker_id: worker.id }]);
  assert.equal(disk.payslip_import_batches[0].staged_by, finance.id);
  const audit = disk.audit_logs.filter((event) => event.action === "PAYSLIP_BATCH_STAGED");
  assert.equal(audit.length, 1);
  assert.deepEqual(audit[0].new_values, { source_revision: 1, row_count: 1, supersedes_id: null });
});

test("same revision cannot be overwritten, and a worker period cannot be double-entered under a fresh reference", async () => {
  const newAmounts = { gross_minor: 71001, deductions_minor: 6100, net_minor: 64901 };
  const edits = fixture({ control_totals: newAmounts, rows: [{ employee_code: worker.employee_code, ...newAmounts }] });
  const duplicate = await request("", { batch: edits, preview_hash: await previewHash(edits) });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.code, "PAYROLL_REVISION_CONFLICT");

  const renamed = fixture({ source_reference: "FICTIONAL-DUPLICATE" });
  const duplicateWorker = await request("", { batch: renamed, preview_hash: await previewHash(renamed) });
  assert.equal(duplicateWorker.status, 409);
  assert.equal(duplicateWorker.body.code, "PAYROLL_WORKER_PERIOD_CONFLICT");
  assert.equal((await read()).payslip_import_batches.length, 1);
});

test("a later source revision preserves the prior snapshot and exposes summary-only history", async () => {
  const prior = (await read()).payslip_import_batches[0];
  const batch = fixture({ source_revision: 3 });
  const saved = await request("", { batch, preview_hash: await previewHash(batch) });
  assert.equal(saved.status, 201);
  assert.equal(saved.body.data.supersedes_id, prior.id);
  const history = await request();
  assert.equal(history.status, 200);
  assert.deepEqual(history.body.data.map(({ source_revision, status }) => [source_revision, status]), [
    [3, "pending_review"], [1, "superseded"]
  ]);
  assert.ok(history.body.data.every((item) => !("rows" in item) && !("preview_hash" in item)));
  assert.deepEqual((await read()).payslip_import_batches[0], prior);
  const stale = fixture({ source_revision: 2 });
  const result = await request("", { batch: stale, preview_hash: await previewHash(stale) });
  assert.equal(result.status, 409);
  assert.equal(result.body.code, "PAYROLL_REVISION_OUTDATED");
});

test("Finance can inspect the saved snapshot but only a different Finance user can approve it", async () => {
  const record = (await read()).payslip_import_batches.at(-1);
  const detail = await request("/" + record.id);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.can_approve, false);
  assert.deepEqual(detail.body.data.rows, fixture().rows);
  assert.equal((await request("/" + record.id, undefined, admin.id)).status, 403);

  const approvalPath = "/" + record.id + "/approve";
  const payload = { reviewed_hash: detail.body.data.reviewed_hash };
  const self = await request(approvalPath, payload);
  assert.equal(self.status, 403);
  assert.equal(self.body.code, "PAYROLL_SELF_APPROVAL");
  assert.equal((await request(approvalPath, payload, admin.id)).status, 403);
  assert.equal((await request(approvalPath, { reviewed_hash: "stale" }, reviewer.id)).status, 409);

  const earlier = (await read()).payslip_import_batches[0];
  const stale = await request("/" + earlier.id + "/approve", { reviewed_hash: earlier.preview_hash }, reviewer.id);
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "PAYROLL_REVIEW_CHANGED");

  const reviewerDetail = await request("/" + record.id, undefined, reviewer.id);
  assert.equal(reviewerDetail.body.data.can_approve, true);
  const results = await Promise.all([
    request(approvalPath, payload, reviewer.id), request(approvalPath, payload, reviewer.id)
  ]);
  assert.ok(results.every((result) => result.status === 200 && result.body.data.status === "approved"));

  const disk = await read();
  const approved = disk.payslip_import_batches.at(-1);
  assert.equal(approved.approved_by, reviewer.id);
  assert.ok(approved.approved_at);
  assert.deepEqual(approved.rows, record.rows);
  const events = disk.audit_logs.filter((event) => event.action === "PAYSLIP_BATCH_APPROVED");
  assert.equal(events.length, 1);
  assert.equal(events[0].actor_id, reviewer.id);
  assert.deepEqual(events[0].new_values, { source_revision: 3, row_count: 1 });
  assert.equal(disk.communication_queue.length, 0);
});

test("an approved revision remains effective until a reviewed correction is approved", async () => {
  const correction = fixture({ source_revision: 4 });
  const saved = await request("", { batch: correction, preview_hash: await previewHash(correction) });
  assert.equal(saved.status, 201);
  const history = await request();
  assert.deepEqual(history.body.data.map(({ source_revision, status }) => [source_revision, status]), [
    [4, "pending_review"], [3, "approved"], [1, "superseded"]
  ]);

  const record = saved.body.data;
  const detail = await request("/" + record.id, undefined, reviewer.id);
  const approvalPath = "/" + record.id + "/approve";
  const snapshot = await read();
  const changed = structuredClone(snapshot);
  changed.users.find((item) => item.id === worker.id).employee_code = "FICTIONAL-CHANGED";
  await writeFile(path, JSON.stringify(changed));
  try {
    const drift = await request(approvalPath, { reviewed_hash: detail.body.data.reviewed_hash }, reviewer.id);
    assert.equal(drift.status, 409);
    assert.equal(drift.body.code, "PAYROLL_WORKER_MAPPING_CHANGED");
  } finally {
    await writeFile(path, JSON.stringify(snapshot));
  }

  const approved = await request(approvalPath, { reviewed_hash: detail.body.data.reviewed_hash }, reviewer.id);
  assert.equal(approved.status, 200);
  assert.deepEqual((await request()).body.data.map(({ source_revision, status }) => [source_revision, status]), [
    [4, "approved"], [3, "superseded"], [1, "superseded"]
  ]);
});
