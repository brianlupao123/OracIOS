// B9: retention report-only preview. Nothing in this file, or in
// retentionController.js, ever deletes a record -- confirmed below by
// asserting automatic_deletion_enabled stays false and the module exports
// no deletion function at all.
import assert from "node:assert/strict";
import test from "node:test";
import * as retentionController from "../src/controllers/retentionController.js";
import { evaluateRetention, RETENTION_DECISION_TABLE, FICTIONAL_AGED_SAMPLE_RECORDS, getRetentionPreview } from "../src/controllers/retentionController.js";

function mockRes() {
  return {
    statusCode: 200, body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; }
  };
}

test("B9: the module exposes no deletion function of any kind", () => {
  const exportNames = Object.keys(retentionController);
  for (const name of exportNames) {
    assert.doesNotMatch(name.toLowerCase(), /delet|purge|remove|expunge/, `export '${name}' looks like a deletion path`);
  }
});

test("B9: a legal hold is honoured regardless of age or an approved period", () => {
  const held = { id: "x", record_class: "tax_accounting", document_issue_date: "1990-01-01", legal_hold: true, hold_reason: "Fictional litigation hold" };
  const result = evaluateRetention(held, { today: new Date("2026-12-13") });
  assert.equal(result.result, "ON_HOLD");
  assert.match(result.message, /Fictional litigation hold/);

  // Even against a hypothetical owner-approved table where the record would
  // otherwise be long past its proposed window, the hold still wins.
  const approvedTable = [{ ...RETENTION_DECISION_TABLE[0], owner_approved: true }];
  const resultWithApprovedTable = evaluateRetention(held, { today: new Date("2026-12-13"), decisionTable: approvedTable });
  assert.equal(resultWithApprovedTable.result, "ON_HOLD");
});

test("B9: every current record class reports PENDING_OWNER_DECISION because nothing is owner-approved yet", () => {
  for (const record of FICTIONAL_AGED_SAMPLE_RECORDS) {
    if (record.legal_hold) continue;
    const result = evaluateRetention(record, { today: new Date("2026-12-13") });
    if (record.record_class === "not_in_table") {
      assert.equal(result.result, "UNKNOWN_CLASS");
    } else {
      assert.equal(result.result, "PENDING_OWNER_DECISION", `${record.id} should be pending, not a settled retention outcome`);
      assert.doesNotMatch(result.result, /ELIGIBLE/);
    }
  }
});

test("B9: an owner-approved period (hypothetical) correctly flags eligibility without deleting anything", () => {
  const approvedTable = [{ ...RETENTION_DECISION_TABLE[0], owner_approved: true }];
  const old = { id: "x", record_class: "tax_accounting", document_issue_date: "2014-01-10", legal_hold: false };
  const recent = { id: "y", record_class: "tax_accounting", document_issue_date: "2024-01-10", legal_hold: false };
  const oldResult = evaluateRetention(old, { today: new Date("2026-12-13"), decisionTable: approvedTable });
  const recentResult = evaluateRetention(recent, { today: new Date("2026-12-13"), decisionTable: approvedTable });
  assert.equal(oldResult.result, "PROPOSED_ELIGIBLE_FOR_REVIEW");
  assert.equal(oldResult.eligible_review_date, "2021-01-10");
  assert.equal(recentResult.result, "PROPOSED_NOT_YET_ELIGIBLE");
  assert.match(oldResult.message, /not a deletion/);
});

test("B9: the preview endpoint is Admin-only and reports automatic_deletion_enabled: false", () => {
  const db = { users: [{ id: "u_admin", role: "Admin" }, { id: "u_hse", role: "HSE & Quality" }] };

  let res = mockRes();
  getRetentionPreview({ db, user: { id: "u_hse" }, body: {} }, res);
  assert.equal(res.statusCode, 403);

  res = mockRes();
  getRetentionPreview({ db, user: { id: "u_admin" }, body: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.automatic_deletion_enabled, false);
  assert.equal(res.body.data.decision_table.every((c) => c.owner_approved === false), true);
  assert.equal(res.body.data.results.length, FICTIONAL_AGED_SAMPLE_RECORDS.length);
  assert.equal(res.body.data.results.some((r) => r.result === "ON_HOLD"), true);
});
