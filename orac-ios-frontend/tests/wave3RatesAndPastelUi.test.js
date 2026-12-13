import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("API client exposes typed rateBooks and pastelBatches namespaces without altering legacy CSV exports", () => {
  const client = read("src/api/client.js");
  assert.match(client, /export const rateBooks = \{/);
  assert.match(client, /\/rate-books\/policy-verification/);
  assert.match(client, /export const pastelBatches = \{/);
  assert.match(client, /\/pastel-batches\/\$\{encodeURIComponent\(id\)\}\/export/);
  assert.match(client, /\/pastel-batches\/\$\{encodeURIComponent\(id\)\}\/reconcile/);
  assert.match(client, /exportPastel\(\)\s*\{\s*return downloadCsv\("\/exports\/pastel\.csv"\)/);
});

test("RateBooksPanel uses shared UI primitives and enforces layer separation between commercial rates and internal costs", () => {
  const panel = read("src/components/RateBooksPanel.jsx");
  assert.match(panel, /import DataTable from "\.\/DataTable\.jsx"/);
  assert.match(panel, /import Button from "\.\/ui\/Button\.jsx"/);
  assert.match(panel, /import Field from "\.\/ui\/Field\.jsx"/);
  assert.match(panel, /commercial_selling/);
  assert.match(panel, /internal_cost/);
  assert.match(panel, /payroll_wage/);
  assert.match(panel, /canViewInternal/);
  assert.match(panel, /rateBooks\.review\(/);
  assert.match(panel, /rateBooks\.publish\(/);
});

test("PastelParallelReviewPanel preserves legacy review CSVs while isolating positional batch export and reconciliation", () => {
  const panel = read("src/components/PastelParallelReviewPanel.jsx");
  assert.match(panel, /reports\.exportPastel\(\)/);
  assert.match(panel, /reports\.exportPastelReviewQuotes\(\)/);
  assert.match(panel, /reports\.exportPastelReviewInvoiceReady\(\)/);
  assert.match(panel, /operationalData\.exportPastelReviewOpenOrders\(\)/);
  assert.match(panel, /pastelBatches\.createBatch\(/);
  assert.match(panel, /pastelBatches\.reconcile\(/);
  assert.match(panel, /pastel_document_number/);
  assert.match(panel, /orac_reference/);
  assert.match(panel, /inv\.sage_due_date/);
  assert.match(panel, /line\.sage_due_date/);
  assert.match(panel, /payment due date,/);
  const settings = read("src/components/PastelMappingSettings.jsx");
  assert.match(settings, /payload\.customer_terms/);
  assert.match(settings, /value="month_end"/);
  assert.match(settings, /value="invoice_date"/);
});
