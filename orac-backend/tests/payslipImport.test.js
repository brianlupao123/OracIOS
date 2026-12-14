import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, test } from "node:test";
import express from "express";
import documentsRouter from "../src/modules/documents/routes.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { roles } from "../src/permissions.js";
import { persistenceMiddleware } from "../src/persistenceMiddleware.js";

const actor = { id: "finance-test", role: roles.FINANCE, is_active: true };
const users = [
  actor,
  { id: "admin-test", role: roles.ADMIN, is_active: true },
  { id: "inactive-finance", role: roles.FINANCE, is_active: false },
  { id: "tech-a", role: roles.TECHNICIAN, employee_code: "TEST-A" },
  { id: "tech-b", role: roles.TECHNICIAN, employee_code: "TEST-B" },
  { id: "tech-c", role: roles.TECHNICIAN, employee_code: "TEST-B" },
  { id: "hr-worker", role: roles.HR, employee_code: "TEST-HR", is_active: true },
  { id: "external", role: roles.CLIENT_VIEWER, employee_code: "TEST-EXTERNAL", is_active: true }
];
const expected = { gross_minor: 52500, deductions_minor: 5000, net_minor: 47500 };
const row = { employee_code: "TEST-A", ...expected };
const batch = {
  period_start: "2026-11-01",
  period_end: "2026-11-30",
  currency: "USD",
  source_reference: "fictional-batch",
  source_revision: 1,
  control_totals: expected,
  rows: [row]
};

let server;
let url;
const locks = [];
let writes = 0;

before(async () => {
  const app = express();
  const store = {
    read: async ({ lock }) => {
      locks.push(lock);
      return { db: { users } };
    },
    write: async () => { writes++; }
  };
  app.use(express.json());
  app.use("/api", persistenceMiddleware(store), (req, _res, next) => {
    req.user = { id: req.get("x-fixture-actor") };
    next();
  }, documentsRouter);
  app.use(errorHandler);
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  url = "http://127.0.0.1:" + server.address().port + "/api/imports/payslips/preview";
});

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  assert.equal(writes, 0);
  assert.ok(locks.length > 0);
  assert.ok(locks.every((lock) => lock === false));
});

async function preview(body, id = actor.id) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-fixture-actor": id },
    body: JSON.stringify(body)
  });
  assert.equal(response.headers.get("cache-control"), "no-store");
  return { status: response.status, body: await response.json() };
}

test("Finance can preview a reconciled batch with no employee-level response data", async () => {
  const result = await preview(batch);
  const { preview_hash: previewHash, ...data } = result.body.data;
  assert.match(previewHash, /^[a-f0-9]{64}$/);
  assert.deepEqual({ ...result, body: { ...result.body, data } }, {
    status: 200,
    body: { success: true, data: {
      period_start: batch.period_start, period_end: batch.period_end,
      currency: "USD", row_count: 1, totals: expected
    } }
  });
  assert.deepEqual(await preview(batch), result);
});

test("Finance can match a mapped HR employee, and a Client Viewer with a code stays outside payroll", async () => {
  assert.equal((await preview({ ...batch, rows: [{ ...row, employee_code: "TEST-HR" }] })).status, 200);
  const external = await preview({ ...batch, rows: [{ ...row, employee_code: "TEST-EXTERNAL" }] });
  assert.equal(external.status, 422);
  assert.match(JSON.stringify(external.body), /UNKNOWN_EMPLOYEE/);
});

test("other roles, inactive Finance and missing fixture users are refused before validation", async () => {
  for (const id of ["admin-test", "tech-a", "inactive-finance", "missing"]) {
    const result = await preview(batch, id);
    assert.equal(result.status, 403);
    assert.equal(result.body.issues, undefined);
  }
});

test("duplicate, ambiguous and unmatched employee codes are reported by row without echoing codes", async () => {
  const result = await preview({ ...batch, rows: [
    row, { ...row, employee_code: " TEST-A " },
    { ...row, employee_code: "TEST-B" }, { ...row, employee_code: "TEST-UNKNOWN" }
  ] });
  assert.equal(result.status, 422);
  assert.deepEqual(result.body.issues.filter((issue) => issue.row), [
    { code: "DUPLICATE_EMPLOYEE", row: 2 },
    { code: "AMBIGUOUS_EMPLOYEE", row: 3 },
    { code: "UNKNOWN_EMPLOYEE", row: 4 }
  ]);
  assert.doesNotMatch(JSON.stringify(result.body), /TEST-/);
});

test("checks row arithmetic and independent control totals", async () => {
  const result = await preview({ ...batch, rows: [{ ...row, net_minor: row.net_minor + 1 }] });
  assert.equal(result.status, 422);
  assert.deepEqual(result.body.issues, [
    { code: "NET_TOTAL_MISMATCH", row: 1 },
    { code: "CONTROL_TOTAL_MISMATCH", field: "control_totals.net_minor" }
  ]);
});

test("rejects inverted and invalid calendar dates", async () => {
  const inverted = await preview({ ...batch, period_end: "2026-10-31" });
  assert.equal(inverted.status, 422);
  assert.deepEqual(inverted.body.issues, [{ code: "PERIOD_ORDER", field: "period_end" }]);

  const invalid = await preview({ ...batch, period_end: "2026-11-31" });
  assert.equal(invalid.status, 422);
  assert.equal(invalid.body.issues[0].field, "period_end");
});

test("rejects decimal amounts, unsafe amounts, and unrecognized fields", async () => {
  const result = await preview({
    ...batch, rows: [{ ...row, gross_minor: 1.23, net_minor: Number.MAX_SAFE_INTEGER + 1, confidential: "fictional" }]
  });
  assert.equal(result.status, 422);
  assert.deepEqual(result.body.issues.map((issue) => issue.field), ["rows.0.gross_minor", "rows.0.net_minor", "rows.0"]);
  assert.doesNotMatch(JSON.stringify(result.body), /fictional|confidential/);
});
