import test from "node:test";
import assert from "node:assert/strict";
import { normalizeDb } from "../src/store.js";
import { previewPastelImportBatch, updatePastelMappingConfig, createPastelExportBatch } from "../src/pastelBatchExport.js";

// D16 Pastel import dry-run and error report — fictional fixtures only.
// Reuses the real export-time validators via previewPastelImportBatch (see
// ORAC_FINANCE_D12_D15_D16_CLAUDE_RETURN_20261213.md) rather than new validation rules.
// Current staging (13a5343) requires every Sage mapping to be set explicitly per mode —
// there is no shipped default chart — so each test configures only what it needs,
// in "test_company_rehearsal" mode (previewPastelImportBatch's and
// createPastelExportBatch's shared default mode).

function makeStore() {
  let seq = 0;
  return { id: (prefix) => `${prefix}_d16_${++seq}`, audit() {} };
}

function configureBaseMapping(db, store, extra = {}) {
  updatePastelMappingConfig(db, store, { id: "fin1" }, {
    mode: "test_company_rehearsal",
    home_currency: "USD",
    customer_terms: { c_ok: { basis: "invoice_date", days: 14 }, c_nocode: { basis: "month_end", days: 0 } },
    gl_accounts: { "SALES-SERVICE": "4000/000" },
    tax_codes: { unconfigured: "00" },
    tax_rates: { "00": 0 },
    ...extra
  });
}

function seedDb() {
  const db = normalizeDb({}, { seedDemoRecords: false });
  db.clients.push(
    { id: "c_ok", name: "Fictional Mapped Client" },
    { id: "c_nocode", name: "Fictional Unmapped Client" }
  );
  // Valid row: fully mapped, USD, current date, GL-mapped line.
  db.invoices.push({
    id: "inv_ok", invoice_number: "INV-D16-OK", client_id: "c_ok", status: "issued",
    currency: "USD", tax_status: "unconfigured", total_amount: 200, generated_at: "2026-12-05T10:00:00Z"
  });
  db.invoice_lines.push({
    id: "il_ok", invoice_id: "inv_ok", description: "Fictional field labour",
    quantity: 10, unit_price: 20, line_total: 200, gl_account_code: "SALES-SERVICE", cost_center: "FIELD"
  });
  // Row with no mapped Pastel customer code.
  db.invoices.push({
    id: "inv_nocode", invoice_number: "INV-D16-NOCODE", client_id: "c_nocode", status: "issued",
    currency: "USD", tax_status: "unconfigured", total_amount: 150, generated_at: "2026-12-05T10:00:00Z"
  });
  db.invoice_lines.push({
    id: "il_nocode", invoice_id: "inv_nocode", description: "Fictional callout",
    quantity: 1, unit_price: 150, line_total: 150, gl_account_code: "SALES-SERVICE", cost_center: "FIELD"
  });
  // Row with an unmapped GL code on its line.
  db.invoices.push({
    id: "inv_badgl", invoice_number: "INV-D16-BADGL", client_id: "c_ok", status: "issued",
    currency: "USD", tax_status: "unconfigured", total_amount: 80, generated_at: "2026-12-06T10:00:00Z"
  });
  db.invoice_lines.push({
    id: "il_badgl", invoice_id: "inv_badgl", description: "Fictional unmapped line",
    quantity: 1, unit_price: 80, line_total: 80, gl_account_code: "SALES-UNKNOWN", cost_center: "FIELD"
  });
  // Row with a currency that doesn't match home currency (home currency is USD).
  db.invoices.push({
    id: "inv_fx", invoice_number: "INV-D16-FX", client_id: "c_ok", status: "issued",
    currency: "ZAR", tax_status: "unconfigured", total_amount: 500, generated_at: "2026-12-06T10:00:00Z"
  });
  db.invoice_lines.push({
    id: "il_fx", invoice_id: "inv_fx", description: "Fictional ZAR line",
    quantity: 1, unit_price: 500, line_total: 500, gl_account_code: "SALES-SERVICE", cost_center: "FIELD"
  });
  return db;
}

test("D16: preflight reports exactly which rows are valid vs rejected, with row number, field, issue and next action — no Sage interaction", () => {
  const db = seedDb();
  const store = makeStore();
  configureBaseMapping(db, store, { customer_codes: { c_ok: "OK001" } });

  const report = previewPastelImportBatch(db, {
    mode: "test_company_rehearsal", period: 12,
    invoice_ids: ["inv_ok", "inv_nocode", "inv_badgl", "inv_fx", "inv_missing"]
  });

  assert.equal(report.valid_count, 1);
  assert.equal(report.rejected_count, 4);
  assert.equal(report.rows.length, 5);

  const byRef = Object.fromEntries(report.rows.map((r) => [r.invoice_reference, r]));
  assert.equal(byRef["INV-D16-OK"].valid, true);

  assert.equal(byRef["INV-D16-NOCODE"].valid, false);
  assert.equal(byRef["INV-D16-NOCODE"].code, "PASTEL_CUSTOMER_CODE_MISSING");
  assert.equal(byRef["INV-D16-NOCODE"].field, "client.pastel_account_code");

  assert.equal(byRef["INV-D16-BADGL"].valid, false);
  assert.equal(byRef["INV-D16-BADGL"].code, "PASTEL_GL_CODE_MISSING");

  assert.equal(byRef["INV-D16-FX"].valid, false);
  assert.equal(byRef["INV-D16-FX"].code, "PASTEL_CURRENCY_MISMATCH");

  const missingRow = report.rows.find((r) => r.invoice_reference === "inv_missing");
  assert.equal(missingRow.valid, false);
  assert.equal(missingRow.code, "INVOICE_NOT_ELIGIBLE_OR_NOT_FOUND");

  // Nothing was exported or locked by running the preview.
  assert.equal((db.pastel_export_batches || []).length, 0);
});

test("D16: a duplicate reference within the same preview batch is flagged without needing a real export", () => {
  const db = seedDb();
  const store = makeStore();
  configureBaseMapping(db, store, { customer_codes: { c_ok: "OK001" } });

  const report = previewPastelImportBatch(db, { mode: "test_company_rehearsal", period: 12, invoice_ids: ["inv_ok", "inv_ok"] });
  assert.equal(report.valid_count, 1);
  assert.equal(report.rejected_count, 1);
  assert.equal(report.rows[1].code, "PASTEL_DUPLICATE_INVOICE_BLOCKED");
});

test("D16: correct-and-retry — fixing the flagged mapping turns a rejected row into a valid one on the next preview", () => {
  const db = seedDb();
  const store = makeStore();
  configureBaseMapping(db, store, { customer_codes: { c_ok: "OK001" } });

  const before = previewPastelImportBatch(db, { mode: "test_company_rehearsal", period: 12, invoice_ids: ["inv_nocode"] });
  assert.equal(before.rows[0].valid, false);
  assert.equal(before.rows[0].code, "PASTEL_CUSTOMER_CODE_MISSING");

  // Finance corrects the exact field the report named.
  updatePastelMappingConfig(db, store, { id: "fin1" }, { mode: "test_company_rehearsal", customer_codes: { c_nocode: "NC001" } });

  const after = previewPastelImportBatch(db, { mode: "test_company_rehearsal", period: 12, invoice_ids: ["inv_nocode"] });
  assert.equal(after.rows[0].valid, true);
  assert.equal(after.valid_count, 1);
});

test("D16: a row already locked in an existing batch is flagged as a duplicate retry, distinct from a first-time mapping error", () => {
  const db = seedDb();
  const store = makeStore();
  configureBaseMapping(db, store, { customer_codes: { c_ok: "OK001" } });
  createPastelExportBatch(db, store, { id: "fin1" }, { mode: "test_company_rehearsal", invoice_ids: ["inv_ok"], period: 12 });

  const report = previewPastelImportBatch(db, { mode: "test_company_rehearsal", period: 12, invoice_ids: ["inv_ok"] });
  assert.equal(report.rows[0].valid, false);
  assert.equal(report.rows[0].code, "PASTEL_DUPLICATE_INVOICE_BLOCKED");
});

test("D16: missing period and missing home-currency mapping are each reported with their own code, not a generic failure", () => {
  const db = seedDb();
  const store = makeStore();

  // No mapping configured at all yet.
  const noMapping = previewPastelImportBatch(db, { mode: "test_company_rehearsal", period: 12, invoice_ids: ["inv_ok"] });
  assert.equal(noMapping.rows[0].valid, false);
  assert.equal(noMapping.rows[0].code, "PASTEL_CUSTOMER_CODE_MISSING");

  configureBaseMapping(db, store, { customer_codes: { c_ok: "OK001" } });
  const noPeriod = previewPastelImportBatch(db, { mode: "test_company_rehearsal", invoice_ids: ["inv_ok"] });
  assert.equal(noPeriod.rows[0].valid, false);
  assert.equal(noPeriod.rows[0].code, "PASTEL_PERIOD_REQUIRED");
});

test("D16 and export use the same period, payment and rehearsal checks without writing a preview", () => {
  const db = seedDb(), store = makeStore();
  const mapping = { customer_codes: { c_ok: "OK001" }, customer_terms: {} };
  configureBaseMapping(db, store, mapping);
  const payload = { invoice_ids: ["inv_ok"], mode: "test_company_rehearsal", period: 12 };
  for (const [change, code] of [
    [{}, "PASTEL_PAYMENT_TERMS_REQUIRED"],
    [{ period: 14 }, "PASTEL_PERIOD_INVALID"],
    [{ period: "1.5" }, "PASTEL_PERIOD_INVALID"],
    [{ mode: "production_staged" }, "PASTEL_REHEARSAL_RECONCILIATION_REQUIRED"]
  ]) {
    const before = JSON.stringify(db);
    const request = { ...payload, ...change };
    const result = previewPastelImportBatch(db, request);
    assert.equal(result.rows[0].code, code);
    assert.throws(() => createPastelExportBatch(db, store, { id: "fin1" }, request), { code });
    assert.equal(JSON.stringify(db), before);
  }
  configureBaseMapping(db, store, { customer_codes: mapping.customer_codes });
  const valid = previewPastelImportBatch(db, payload);
  assert.equal(valid.rows[0].due_date, "19/12/2026");
  assert.equal(valid.rejected_count, 0);
  const duplicate = { ...payload, invoice_ids: ["inv_ok", "inv_ok"] };
  assert.throws(() => createPastelExportBatch(db, store, { id: "fin1" }, duplicate), { code: "PASTEL_DUPLICATE_INVOICE_BLOCKED" });
  assert.equal(db.pastel_export_batches.length, 0);
});
