import test from "node:test";
import assert from "node:assert/strict";
import { planAllocation } from "../src/lib/paymentAllocation.js";

const a = { id: "a", invoice_number: "TEST-1", client_id: "example", currency: "USD", outstanding: 82.11 };
const b = { ...a, id: "b", invoice_number: "TEST-2", outstanding: 30 };

test("Allocation preview preserves balances and separates unapplied money", () => {
  const plan = planAllocation("100.55", [a,b], { a: "82.11", b: "15.99" });
  assert.deepEqual(plan, {
    rows: [{ id: "a", applied: 82.11, balance: 0 }, { id: "b", applied: 15.99, balance: 14.01 }],
    applied: 98.10, unallocated: 2.45
  });
  assert.equal(a.outstanding, 82.11);
  assert.equal(planAllocation("100", [a,b], {}).unallocated, 100);
});

test("Allocation preview rejects excess, duplicates, unknown currency and mixed accounts", () => {
  for (const value of ["-1","1.234","", "0","1e5","NaN"]) assert.throws(() => planAllocation(value, [a], {}));
  assert.throws(() => planAllocation(100, [a], { a: 83 }));
  assert.throws(() => planAllocation(50, [a,b], { a: 32.11, b: 18 }));
  for (const row of [a, { ...b, currency: "ZAR" }, { ...b, client_id: "other" }, { ...b, currency: "" }])
    assert.throws(() => planAllocation(100, [a,row], {}));
});
