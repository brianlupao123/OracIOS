import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { buildRevisionPayload, buildUpdateQuotePayload, quoteActionsFor } from "../src/quoteModel.js";

const page = readFileSync(new URL("../src/pages/QuotationsPage.jsx", import.meta.url), "utf8");
const form = (more = {}) => ({
  client_id: "c1", discount_percent: 10, validity_days: 45, scope_summary: "Pump repair", assumptions: "", revision_reason: " Client changed the scope ",
  lines: [
    { description: "Fitter", quantity: "30", unit_price: 14, unit_of_measure: "hours", cost_type: "labour", rate_item_key: "FIT", rate_source_line_id: "ql1", item_type: "standard" },
    { description: "Bearing", quantity: 2, unit_price: 90, unit_of_measure: "each", cost_type: "material", item_source_type: "stock", item_source_id: "s1", item_type: "standard" },
    { description: "Crane", quantity: 1, unit_price: 300, unit_of_measure: "days", cost_type: "equipment", item_source_type: "other", item_type: "optional" }
  ],
  ...more
});

test("a revision sends every term and every line detail, with the reason", () => {
  const payload = buildRevisionPayload(form());
  assert.deepEqual([payload.reason, payload.discount_percent, payload.validity_days, payload.scope_summary, payload.assumptions], ["Client changed the scope", 10, 45, "Pump repair", null]);
  assert.deepEqual(payload.lines.map((l) => [l.quantity, l.unit_of_measure, l.item_type, l.rate_source_line_id ?? null, l.item_source_id ?? null]), [
    [30, "hours", "standard", "ql1", null], [2, "each", "standard", null, "s1"], [1, "days", "optional", null, null]
  ]);
  assert.equal(Object.hasOwn(payload, "client_id"), false);
});

test("only a line priced per hour is billed by the hour", () => {
  const { lines } = buildRevisionPayload(form());
  assert.deepEqual(lines.map((l) => [l.pricing_basis, l.completion_rule ?? null]), [["hourly", null], ["material", null], ["fixed", "supervisor_confirmed_timesheet"]]);
  const [minimum] = buildRevisionPayload(form({ lines: [{ ...form().lines[0], pricing_basis: "minimum_hours", planned_hours: 40 }] })).lines;
  assert.deepEqual([minimum.pricing_basis, minimum.planned_hours], ["minimum_hours", 40]);
});

test("removing a discount, the scope or a longer validity from a draft is really saved", () => {
  const payload = buildUpdateQuotePayload(form({ discount_percent: 0, validity_days: 30, scope_summary: "" }));
  assert.deepEqual([payload.discount_percent, payload.validity_days, payload.scope_summary], [0, 30, null]);
});

test("a saved revision offers Revise, not Edit", () => {
  assert.equal(quoteActionsFor({ status: "Draft" }).canEdit, true);
  assert.deepEqual([quoteActionsFor({ status: "Draft", v5_commercial_workflow: true }).canEdit, quoteActionsFor({ status: "Draft", v5_commercial_workflow: true }).canSend], [false, true]);
});

test("Revise opens the full quotation form and asks for the reason", () => {
  assert.match(page, /openEdit\(quote, "revise"\)/);
  assert.match(page, /quotesApi\.createRevision\(editingId, buildRevisionPayload\(form\)\)/);
  assert.match(page, /Say why the quotation is being revised\./);
});
