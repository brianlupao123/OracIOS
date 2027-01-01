import test from "node:test";
import assert from "node:assert/strict";
import { scheduleView } from "../src/lib/scheduleView.js";

test("a filter change hides old amounts and rows but keeps the toolbar options", () => {
  const initial = { filters: {} };
  const data = { orders: [{ order_id: "one" }], filter_options: { departments: ["Supply"] } };
  const previous = { request: initial, data };
  const next = { filters: { reconciliation_only: true } };
  assert.equal(scheduleView(initial, previous).schedule, data);
  assert.deepEqual(scheduleView(next, previous), {
    loading: true, schedule: null, filterOptions: data.filter_options
  });
  assert.equal(scheduleView({ ...initial }, previous).schedule, null);
});

test("a failed read is distinct from a pending request and a confirmed empty list", () => {
  const request = {};
  assert.equal(scheduleView(request, null).loading, true);
  const failure = scheduleView(request, { request, data: null });
  assert.equal(failure.loading, false);
  assert.equal(failure.schedule, null);
  const empty = scheduleView(request, { request, data: { orders: [] } });
  assert.deepEqual(empty.schedule.orders, []);
});
