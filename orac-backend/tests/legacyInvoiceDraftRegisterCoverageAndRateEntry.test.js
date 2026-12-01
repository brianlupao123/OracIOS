// TRACE-02 candidate fix: legacy invoice-draft register-coverage resolution and
// the new fail-closed refusal for unlinked, approved V2 Timesheet evidence.
// Fictional fixture data only. Pure controller-level tests (no HTTP, no real
// PostgreSQL) following the existing pattern in endToEndIndustrialWorkflowAudit.test.js.
import test from "node:test";
import assert from "node:assert/strict";
import { makeDb, makeStore, req, addTimesheet } from "./helpers/worksheetRegisterFixture.js";
import { createLegacyInvoiceDraft, issueLegacyInvoiceDraft } from "../src/controllers/legacyInvoiceDraftController.js";

function call(fn, db, userId, body = {}, params = {}) {
  const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  fn(req(db, userId, body, params, db.__store || (db.__store = makeStore())), res);
  return res;
}

// Field_Dispatch quote + verified PO, so invoiceReadinessBlock() clears before
// this fix's own check runs -- the new refusal must be reached, not masked by
// an earlier gate.
function readyQuoteAndPo(db) {
  db.quotes[0].status = "Field_Dispatch";
  db.quotes[0].total_amount = 3910; // mirrors JOB-0006's real fixture quote total
  db.purchase_orders[0] = { ...db.purchase_orders[0], status: "verified", po_reference: "PO-TEST-1", po_amount: 5000 };
  db.invoice_lines = [];
}

function approvedRegister(overrides = {}) {
  return {
    id: "reg_test_1", reference: "WKS-TEST-001", status: "Approved",
    roster: [{ key: "r1", technician_id: "u_tech1" }],
    lines: [{ roster_key: "r1", date: "2026-09-05", normal: 8, ot_15: 0, ot_20: 0 }],
    ...overrides
  };
}

test("linked V2 Timesheet plus matching Approved register produces correct coverage annotation", () => {
  const db = makeDb();
  readyQuoteAndPo(db);
  const ws = addTimesheet(db, { technician_id: "u_tech1", dispatch: "d_1", date: "2026-09-05", breakdown: { normal: 8, ot_15: 0, ot_20: 0 } });
  db.timesheets.push({ id: "ts_1", dispatch_card_id: "d_1", user_id: "u_tech1", source_worksheet_id: ws.id, work_date: "2026-09-05", hours_logged: 8, hourly_rate: 10, notes: "" });
  db.worksheet_registers.push(approvedRegister());

  const res = call(createLegacyInvoiceDraft, db, "u_sales", { idempotency_key: "k1" }, { id: "d_1" });
  assert.equal(res.statusCode, 201);
  const candidate = res.body.data.candidate;
  assert.deepEqual(candidate.register_ids, ["reg_test_1"]);
  assert.equal(candidate.worksheet_register_coverage.length, 1);
  const line = candidate.worksheet_register_coverage[0];
  assert.equal(line.technician_id, "u_tech1");
  assert.equal(line.work_date, "2026-09-05");
  assert.equal(line.register_id, "reg_test_1");
  assert.equal(line.covered, true);
});

test("linked legacy entry with no matching register remains unannotated and unblocked even when the V5-only register-coverage flag is forced on", () => {
  const priorFlag = process.env.ORAC_REQUIRE_REGISTER_COVERAGE;
  process.env.ORAC_REQUIRE_REGISTER_COVERAGE = "true"; // explicitly prove it has no effect on this path
  try {
    const db = makeDb();
    readyQuoteAndPo(db);
    const ws = addTimesheet(db, { technician_id: "u_tech1", dispatch: "d_1", date: "2026-09-05", breakdown: { normal: 8, ot_15: 0, ot_20: 0 } });
    db.timesheets.push({ id: "ts_1", dispatch_card_id: "d_1", user_id: "u_tech1", source_worksheet_id: ws.id, work_date: "2026-09-05", hours_logged: 8, hourly_rate: 10, notes: "" });
    // No worksheet_registers at all.

    const res = call(createLegacyInvoiceDraft, db, "u_sales", { idempotency_key: "k2" }, { id: "d_1" });
    assert.equal(res.statusCode, 201, "the legacy path must never be hard-blocked by the V5-only coverage flag");
    const candidate = res.body.data.candidate;
    assert.deepEqual(candidate.register_ids, []);
    assert.equal(candidate.worksheet_register_coverage.length, 1);
    assert.equal(candidate.worksheet_register_coverage[0].covered, false);
    assert.equal(candidate.worksheet_register_coverage[0].register_id, null);
  } finally {
    if (priorFlag === undefined) delete process.env.ORAC_REQUIRE_REGISTER_COVERAGE; else process.env.ORAC_REQUIRE_REGISTER_COVERAGE = priorFlag;
  }
});

test("V2-only evidence (JOB-0006's exact case) refuses deterministically and creates no draft or idempotency record", () => {
  const db = makeDb();
  readyQuoteAndPo(db);
  // Approved V2 Timesheet on d_2, but zero legacy db.timesheets entries anywhere -- the
  // pre-existing zero-evidence quote-total fallback this guard must now refuse instead of silently using.
  addTimesheet(db, { technician_id: "u_tech1", dispatch: "d_2", date: "2026-09-06", breakdown: { normal: 8, ot_15: 0, ot_20: 0 } });

  const first = call(createLegacyInvoiceDraft, db, "u_sales", { idempotency_key: "k3" }, { id: "d_2" });
  assert.equal(first.statusCode, 409);
  assert.equal(first.body.code, "LEGACY_RATE_ENTRY_REQUIRED");
  assert.equal((db.legacy_invoice_drafts || []).length, 0);
  assert.equal((db.legacy_invoice_idempotency || []).length, 0);

  // Deterministic: retrying (even with a fresh idempotency key, since nothing was ever recorded) refuses the same way.
  const second = call(createLegacyInvoiceDraft, db, "u_sales", { idempotency_key: "k3b" }, { id: "d_2" });
  assert.equal(second.statusCode, 409);
  assert.equal(second.body.code, "LEGACY_RATE_ENTRY_REQUIRED");
  assert.equal((db.legacy_invoice_drafts || []).length, 0);
  assert.equal((db.legacy_invoice_idempotency || []).length, 0);
  assert.equal((db.invoices || []).length, 0);
});

test("existing legacy-entry billing (a dispatch with no unlinked V2 evidence) still drafts and issues normally", () => {
  const db = makeDb();
  readyQuoteAndPo(db);
  const ws = addTimesheet(db, { technician_id: "u_tech1", dispatch: "d_1", date: "2026-09-05", breakdown: { normal: 8, ot_15: 0, ot_20: 0 } });
  db.timesheets.push({ id: "ts_1", dispatch_card_id: "d_1", user_id: "u_tech1", source_worksheet_id: ws.id, work_date: "2026-09-05", hours_logged: 8, hourly_rate: 10, notes: "" });

  const draftRes = call(createLegacyInvoiceDraft, db, "u_sales", { idempotency_key: "k4" }, { id: "d_1" });
  assert.equal(draftRes.statusCode, 201);
  assert.equal(draftRes.body.data.candidate.labor_total, 80);
  assert.equal(draftRes.body.data.candidate.total, 80);

  const issueRes = call(issueLegacyInvoiceDraft, db, "u_fin", { idempotency_key: "k4-issue" }, { id: draftRes.body.data.id });
  assert.equal(issueRes.statusCode, 201);
  assert.equal(db.invoices.length, 1);
  assert.equal(db.invoices[0].total_amount, 80);
});
