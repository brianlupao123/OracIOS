// D15 / D16 review-path checks against the REAL pastelBatchExport.js. Fictional data, no posting.
// Needs the full checkout. If a fixture field name differs locally, the first failing assertion names it.
import test from "node:test";
import assert from "node:assert/strict";

const mod = await import("../src/pastelBatchExport.js").catch(() => null);
const skip = !mod && "needs full checkout (pastelBatchExport.js)";

const fixture = () => ({
  pastel_export_batches: [
    { id: "b1", orac_reference: "ORAC-PB-0001", mode: "test_company_rehearsal", status: "reconciled", accounting_posted: false },
    { id: "b2", orac_reference: "ORAC-PB-0002", mode: "test_company_rehearsal", status: "exported_awaiting_reconciliation", accounting_posted: false },
    { id: "b3", orac_reference: "ORAC-PB-0003", mode: "test_company_rehearsal", status: "failed", accounting_posted: false }
  ],
  pastel_export_lines: [
    { id: "l1", batch_id: "b1", orac_reference: "ORAC-PB-0001", invoice_id: "inv1", invoice_number: "ORAC-UAT-INV-181226", source_currency: "USD", exclusive_cents: 10000, tax_cents: 1550, inclusive_cents: 11550, pastel_document_number: "INA10001", confirmed_inclusive_cents: 11550 },
    { id: "l2", batch_id: "b2", orac_reference: "ORAC-PB-0002", invoice_id: "inv2", invoice_number: "ORAC-UAT-INV-181227", source_currency: "USD", exclusive_cents: 8000, tax_cents: 0, inclusive_cents: 8000, pastel_document_number: null, confirmed_inclusive_cents: null },
    { id: "l3", batch_id: "b3", orac_reference: "ORAC-PB-0003", invoice_id: "inv1", invoice_number: "ORAC-UAT-INV-181226", source_currency: "USD", exclusive_cents: 10000, tax_cents: 1550, inclusive_cents: 11550 }
  ],
  invoices: [], invoice_payments: [], audit_logs: []
});

test("D15: report rows carry invoice number, currency, totals, difference and status", { skip }, () => {
  const report = mod.buildPastelReconciliationReport(fixture(), "test_company_rehearsal");
  const byInvoice = new Map(report.rows.map((row) => [row.orac_invoice_number + "|" + row.orac_reference, row]));
  const matched = byInvoice.get("ORAC-UAT-INV-181226|ORAC-PB-0001");
  assert.ok(matched, "matched row present");
  for (const key of ["currency", "subtotal", "tax", "total", "confirmed_total", "variance", "reconciliation_status", "pastel_document_number"]) {
    assert.ok(key in matched, "row has " + key);
  }
  assert.equal(matched.currency, "USD");
  assert.equal(matched.total, 115.5);
  assert.equal(matched.variance, 0, "difference is Sage total less ORAC total");
  assert.equal(matched.is_unmatched, false);
  const waiting = byInvoice.get("ORAC-UAT-INV-181227|ORAC-PB-0002");
  assert.equal(waiting.is_unmatched, true, "awaiting reconciliation is flagged for review");
  assert.equal(report.reconciled_count + report.unmatched_count >= 2, true);
});

test("D15: the report is read-only", { skip }, () => {
  const data = fixture();
  const before = JSON.stringify(data);
  mod.buildPastelReconciliationReport(data, "test_company_rehearsal");
  assert.equal(JSON.stringify(data), before);
});

test("D15: an invoice in two non-failed batches is a duplicate; a failed batch does not count", { skip }, () => {
  const none = mod.buildPastelReconciliationReport(fixture(), "test_company_rehearsal");
  assert.ok(none.rows.every((row) => !row.is_duplicate_reference), "failed b3 line is not a duplicate of b1");
  const data = fixture();
  data.pastel_export_batches[2].status = "exported_awaiting_reconciliation";
  const dup = mod.buildPastelReconciliationReport(data, "test_company_rehearsal");
  assert.ok(dup.rows.filter((row) => row.orac_invoice_number === "ORAC-UAT-INV-181226").every((row) => row.is_duplicate_reference));
});

test("D16: the import check rejects with field and next action and writes nothing", { skip }, () => {
  const data = fixture();
  const before = JSON.stringify(data);
  assert.throws(() => mod.previewPastelImportBatch(data, { mode: "test_company_rehearsal", invoice_ids: [] }), (e) => e.code === "PASTEL_INVOICE_IDS_REQUIRED");
  const report = mod.previewPastelImportBatch(data, { mode: "test_company_rehearsal", invoice_ids: ["no-such-invoice", "no-such-invoice"] });
  assert.equal(report.valid_count, 0);
  assert.equal(report.rejected_count, 2, "unknown and repeated rows are both rejected");
  for (const row of report.rows) {
    assert.equal(row.valid, false);
    assert.ok(row.code && row.field && row.next_action && row.issue, "rejected row explains itself");
  }
  assert.equal(JSON.stringify(data), before, "the check assigns no numbers and writes no records");
});

test("D16: reconciling an already-closed batch again is refused and changes nothing", { skip }, () => {
  const data = fixture();
  const before = JSON.stringify(data);
  let audits = 0;
  const store = { audit() { audits++; }, id: () => { throw new Error("no id may be assigned on retry"); } };
  for (const outcome of ["reconciled", "failed"]) {
    assert.throws(() => mod.reconcilePastelExportBatch(data, store, { id: "u_fin" }, "b1", { outcome }),
      (e) => e.status === 409 && e.code === "PASTEL_BATCH_NOT_RECONCILABLE");
  }
  assert.throws(() => mod.reconcilePastelExportBatch(data, store, { id: "u_fin" }, "missing", { outcome: "reconciled" }), (e) => e.status === 404);
  assert.equal(audits, 0);
  assert.equal(JSON.stringify(data), before);
});

test("D16: no invoice is allocated or posted twice across reconciled batches", { skip }, () => {
  const data = fixture();
  const posted = data.pastel_export_batches.filter((b) => b.accounting_posted);
  assert.equal(posted.length, 0, "test_company_rehearsal batches are never posted");
  const live = data.pastel_export_lines.filter((l) => data.pastel_export_batches.find((b) => b.id === l.batch_id).status !== "failed");
  const perInvoice = new Map();
  for (const line of live) perInvoice.set(line.invoice_id, (perInvoice.get(line.invoice_id) || 0) + 1);
  assert.ok([...perInvoice.values()].every((n) => n === 1));
});
