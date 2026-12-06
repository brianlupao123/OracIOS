// Batch 5.1 (B5b): browser prompt/confirm replaced by in-page reason and confirm dialogs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { reasonProblem } from "../src/lib/reasonDialogModel.js";
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const FILES = ["src/components/InvoiceSettlementPanel.jsx", "src/pages/FinanceCommercialPage.jsx", "src/pages/ProcurementPage.jsx", "src/components/TimesheetOutboxPanel.jsx"];

test("no window.prompt / prompt() / window.confirm remains in the converted files", () => {
  for (const f of FILES) {
    const s = read(f);
    assert.equal(/window\.prompt|(^|[^.\w])prompt\(|window\.confirm/.test(s), false, f);
  }
});

test("reason rule: required reason gives a specific message; optional comments accept empty", () => {
  assert.equal(reasonProblem("  ", { label: "Reason for rejecting" }), "Enter a reason for rejecting");
  assert.equal(reasonProblem("", { required: false, label: "Comments (optional)" }), "");
  assert.equal(reasonProblem("x".repeat(501), { label: "Reason" }), "Reason must be 500 characters or fewer");
  assert.equal(reasonProblem("Wrong amount", { label: "Reason" }), "");
});

test("money actions keep their server calls unchanged and pass the typed reason through", () => {
  const settle = read("src/components/InvoiceSettlementPanel.jsx");
  assert.match(settle, /invoices\.voidPayment\(invoice\.id, payment\.id, reason\.trim\(\)\)/);
  assert.match(settle, /invoices\.issueCreditNote\(note\.id, newKey\(\)\)/);
  assert.match(settle, /A different Finance\/Admin user must issue it\./);
  assert.match(read("src/pages/FinanceCommercialPage.jsx"), /quotesApi\.rejectPo\(po\.quotation_id, reason\.trim\(\)\)/);
});

test("procurement: Cancel no longer approves or rejects; a rejection needs a reason", () => {
  const p = read("src/pages/ProcurementPage.jsx");
  assert.match(p, /onCancel=\{\(\) => setPrDecision\(null\)\}/);
  assert.match(p, /required=\{prDecision\?\.action === "REJECT"\}/);
});

test("ReasonDialog has a persistent label, linked error summary, and no native validation bubbles", () => {
  const d = read("src/components/ui/ReasonDialog.jsx");
  assert.match(d, /<form noValidate/);
  assert.match(d, /There is a problem/);
  assert.match(d, /<Field id=\{fieldId\} label=\{label\}/);
});
