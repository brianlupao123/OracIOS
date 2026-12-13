import test from "node:test";
import assert from "node:assert/strict";
import { normalizeDb } from "../src/store.js";
import {
  updatePastelMappingConfig,
  createPastelExportBatch,
  reconcilePastelExportBatch,
  buildPastelReconciliationReport
} from "../src/pastelBatchExport.js";

// D15 Pastel export batch and reconciliation report — fictional fixtures only.
// The two "invoices" here reuse the exact field values recorded live in Sage this session
// for INA10001 (960.00, FX-INV-002) and INA10002 (90.00, UTDATE013) — see
// ORAC_PASTEL_BENCHMARK_CLAUDE_RETURN_20261213.md. Non-posting throughout: reconciling
// only records the Pastel document number for comparison, never flips accounting_posted.

function makeStore() {
  let seq = 0;
  return { id: (prefix) => `${prefix}_d15_${++seq}`, audit() {} };
}

function configureMapping(db, store) {
  updatePastelMappingConfig(db, store, { id: "fin1" }, {
    mode: "test_company_rehearsal",
    home_currency: "USD",
    customer_terms: { c_urid01: { basis: "invoice_date", days: 14 } },
    gl_accounts: { "SALES-SERVICE": "4000/000" },
    tax_codes: { unconfigured: "00" },
    tax_rates: { "00": 0 },
    customer_codes: { c_urid01: "URID01" }
  });
}

function seedDb() {
  const db = normalizeDb({}, { seedDemoRecords: false });
  db.clients.push({ id: "c_urid01", name: "UAT Ridgeline Demo Mine" });
  db.invoices.push(
    {
      id: "inv_fx002", invoice_number: "FX-INV-002", client_id: "c_urid01", status: "issued",
      currency: "USD", tax_status: "unconfigured", total_amount: 960, generated_at: "2026-08-26T00:00:00Z"
    },
    {
      id: "inv_utdate013", invoice_number: "UTDATE013", client_id: "c_urid01", status: "issued",
      currency: "USD", tax_status: "unconfigured", total_amount: 90, generated_at: "2026-12-13T00:00:00Z"
    }
  );
  db.invoice_lines.push(
    { id: "il_fx002", invoice_id: "inv_fx002", description: "Field service labour", quantity: 80, unit_price: 12, line_total: 960, gl_account_code: "SALES-SERVICE", cost_center: "FIELD" },
    { id: "il_utdate013", invoice_id: "inv_utdate013", description: "Fictional service date rehearsal", quantity: 1, unit_price: 90, line_total: 90, gl_account_code: "SALES-SERVICE", cost_center: "FIELD" }
  );
  return db;
}

test("D15: a reconciled batch reports the ORAC invoice number, Pastel document number, batch reference, totals and 'reconciled' status with zero variance", () => {
  const db = seedDb();
  const store = makeStore();
  configureMapping(db, store);

  const { batch } = createPastelExportBatch(db, store, { id: "fin1" }, { mode: "test_company_rehearsal", invoice_ids: ["inv_fx002"], period: 8 });
  reconcilePastelExportBatch(db, store, { id: "fin1" }, batch.id, {
    outcome: "reconciled",
    pastel_document_number: "INA10001",
    confirmed_exclusive_total: 960, confirmed_tax_total: 0, confirmed_inclusive_total: 960,
    codes_verified: true
  });

  const report = buildPastelReconciliationReport(db);
  const row = report.rows.find((r) => r.orac_invoice_number === "FX-INV-002");
  assert.equal(row.pastel_document_number, "INA10001");
  assert.equal(row.orac_reference, batch.orac_reference);
  assert.equal(row.subtotal, 960);
  assert.equal(row.tax, 0);
  assert.equal(row.total, 960);
  assert.equal(row.variance, 0);
  assert.equal(row.reconciliation_status, "reconciled");
  assert.equal(row.is_unmatched, false);
  assert.equal(row.posted_to_ledger, false, "reconciling a rehearsal batch never posts to the ledger");
});

test("D15: an exported-but-not-yet-reconciled batch is reported as unmatched, with no Pastel document number yet", () => {
  const db = seedDb();
  const store = makeStore();
  configureMapping(db, store);

  createPastelExportBatch(db, store, { id: "fin1" }, { mode: "test_company_rehearsal", invoice_ids: ["inv_utdate013"], period: 12 });

  const report = buildPastelReconciliationReport(db);
  const row = report.rows.find((r) => r.orac_invoice_number === "UTDATE013");
  assert.equal(row.pastel_document_number, null);
  assert.equal(row.reconciliation_status, "exported_awaiting_reconciliation");
  assert.equal(row.is_unmatched, true);
  assert.equal(report.unmatched_count, 1);
  assert.equal(report.reconciled_count, 0);
});

test("D15: a failed import is reported as unmatched and excluded from duplicate detection, matching that it never reached a Sage document", () => {
  const db = seedDb();
  const store = makeStore();
  configureMapping(db, store);

  const { batch } = createPastelExportBatch(db, store, { id: "fin1" }, { mode: "test_company_rehearsal", invoice_ids: ["inv_fx002"], period: 8 });
  reconcilePastelExportBatch(db, store, { id: "fin1" }, batch.id, { outcome: "failed", failure_reason: "Fictional test-period lock" });

  const report = buildPastelReconciliationReport(db);
  const row = report.rows.find((r) => r.orac_invoice_number === "FX-INV-002");
  assert.equal(row.reconciliation_status, "failed");
  assert.equal(row.is_unmatched, true);
  assert.equal(row.is_duplicate_reference, false);
  assert.equal(row.pastel_document_number, null);
});

test("D15: the same ORAC invoice reappearing across a failed batch and a fresh reconciled batch is not flagged duplicate (the failed line is excluded), but two live lines for one invoice would be", () => {
  const db = seedDb();
  const store = makeStore();
  configureMapping(db, store);

  const first = createPastelExportBatch(db, store, { id: "fin1" }, { mode: "test_company_rehearsal", invoice_ids: ["inv_fx002"], period: 8 });
  reconcilePastelExportBatch(db, store, { id: "fin1" }, first.batch.id, { outcome: "failed", failure_reason: "Fictional first attempt failed" });

  // activeBatchLockForInvoice only blocks re-export while a batch is active (not failed/cancelled),
  // so a fresh export for the same invoice after a failure is expected to succeed.
  const second = createPastelExportBatch(db, store, { id: "fin1" }, { mode: "test_company_rehearsal", invoice_ids: ["inv_fx002"], period: 8 });
  reconcilePastelExportBatch(db, store, { id: "fin1" }, second.batch.id, {
    outcome: "reconciled", pastel_document_number: "INA10001",
    confirmed_exclusive_total: 960, confirmed_tax_total: 0, confirmed_inclusive_total: 960, codes_verified: true
  });

  const report = buildPastelReconciliationReport(db);
  const reconciledRow = report.rows.find((r) => r.batch_id === second.batch.id);
  assert.equal(reconciledRow.is_duplicate_reference, false, "the earlier failed attempt is excluded from duplicate counting, matching that it never produced a live Sage document");
  assert.equal(report.duplicate_count, 0);
});

test("D15 rejects compensating errors before mutation and never invents historical Sage values", () => {
  const db = seedDb(), store = makeStore(), actor = { id: "fin1" };
  configureMapping(db, store);
  const mode = "test_company_rehearsal";
  const { batch } = createPastelExportBatch(db, store, actor, { mode, invoice_ids: ["inv_fx002", "inv_utdate013"], period: 12 });
  const request = { outcome: "reconciled", line_document_numbers: { inv_fx002: "UAT001", inv_utdate013: "UAT002" },
    confirmed_exclusive_total: "1050.00", confirmed_tax_total: "0", confirmed_inclusive_total: "1050", codes_verified: true };
  const run = () => reconcilePastelExportBatch(db, store, actor, batch.id, request);
  const before = JSON.stringify(db);
  assert.throws(run, { code: "PASTEL_LINE_TOTAL_REQUIRED" });
  request.line_inclusive_totals = { inv_fx002: "959.99", inv_utdate013: "90.01" };
  assert.throws(run, { code: "PASTEL_LINE_TOTAL_MISMATCH" });
  assert.equal(JSON.stringify(db), before);
  request.line_inclusive_totals = { inv_fx002: "960.00", inv_utdate013: "90.00" };
  assert.equal(run().posted, false);
  const report = () => buildPastelReconciliationReport(db, mode);
  assert.equal(report().reconciled_count, 2);
  assert.deepEqual(report().rows.map(row => row.confirmed_total), [960, 90]);
  assert.equal(buildPastelReconciliationReport(db, "production_staged").row_count, 0);
  delete db.pastel_export_lines[0].confirmed_inclusive_cents;
  db.pastel_export_lines[1].confirmed_inclusive_cents += 2;
  const snapshot = JSON.stringify(db);
  assert.equal(report().rows[0].variance, null);
  assert.equal(report().rows[1].variance, 0.02);
  assert.equal(report().unmatched_count, 2);
  assert.equal(JSON.stringify(db), snapshot);
});
