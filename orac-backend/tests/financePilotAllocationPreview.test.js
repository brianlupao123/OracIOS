// D12 follow-up: split receipt and unallocated balance, preview only. Fictional data.
import test from "node:test";
import assert from "node:assert/strict";
import { previewReceiptAllocation, settlementSummary, RECEIPT_ALLOCATION_POLICY } from "../src/invoiceSettlement.js";

const db = () => ({
  invoices: [
    { id: "i1", invoice_number: "ORAC-UAT-INV-181226", client_id: "c1", total_amount: 115.5, status: "sent" },
    { id: "i2", invoice_number: "ORAC-UAT-INV-181227", client_id: "c1", total_amount: 80, status: "sent" },
    { id: "i3", invoice_number: "ORAC-UAT-INV-OTHER", client_id: "c2", total_amount: 40, status: "sent" },
    { id: "i4", invoice_number: "ORAC-UAT-INV-VOID", client_id: "c1", total_amount: 40, status: "voided" }
  ],
  invoice_payments: [], invoice_credit_notes: [], audit_logs: []
});
const receipt = (extra = {}) => ({
  reference: "FICT-RCPT-001", currency: "USD", amount: 100, received_on: "2026-12-18",
  allocations: [{ invoice_id: "i1", amount: 50 }], ...extra
});
const codes = (r) => r.blockers.map((b) => b.code);

test("D12 case: one invoice, partial receipt of 50.00 leaves 65.50", () => {
  const r = previewReceiptAllocation(db(), receipt({ amount: 50 }));
  assert.deepEqual(r.blockers, []);
  assert.equal(r.lines[0].after.outstanding_amount, 65.5);
  assert.equal(r.lines[0].after.status, "partially_paid");
  assert.equal(r.receipt.unallocated_amount, 0);
});

test("split receipt: 100.00 = 50.00 + 30.00 leaves 20.00 unallocated and is flagged, not written", () => {
  const data = db();
  data.invoices[1].total_amount = 80;
  const before = JSON.stringify(data);
  const r = previewReceiptAllocation(data, receipt({ allocations: [{ invoice_id: "i1", amount: 50 }, { invoice_id: "i2", amount: 30 }] }));
  assert.deepEqual(r.blockers, []);
  assert.deepEqual(r.lines.map((l) => [l.invoice_number, l.applied_amount, l.after.outstanding_amount]), [["ORAC-UAT-INV-181226", 50, 65.5], ["ORAC-UAT-INV-181227", 30, 50]]);
  assert.deepEqual(r.receipt, { reference: "FICT-RCPT-001", currency: "USD", received_on: "2026-12-18", amount: 100, allocated_amount: 80, unallocated_amount: 20 });
  assert.deepEqual(r.warnings.map((w) => w.code), ["SPLIT_NOT_RECORDABLE_TODAY", "UNALLOCATED_BALANCE"]);
  assert.deepEqual(r.writes, []);
  assert.equal(r.policy_status, "not_approved");
  assert.equal(RECEIPT_ALLOCATION_POLICY.approved, false);
  assert.deepEqual(r.proposed_audit.map((a) => a.action), ["RECEIPT_ALLOCATED", "RECEIPT_ALLOCATED", "RECEIPT_UNALLOCATED_BALANCE_HELD"]);
  assert.equal(JSON.stringify(data), before, "the database is unchanged and nothing is audited");
});

test("a full allocation moves status to paid; the preview matches settlementSummary arithmetic", () => {
  const data = db();
  const r = previewReceiptAllocation(data, receipt({ amount: 115.5, allocations: [{ invoice_id: "i1", amount: 115.5 }] }));
  assert.equal(r.lines[0].after.status, "paid");
  data.invoice_payments.push({ invoice_id: "i1", amount: 115.5 });
  assert.equal(settlementSummary(data, data.invoices[0]).outstanding_amount, r.lines[0].after.outstanding_amount);
});

test("blockers: currency, over-allocation, over-receipt, client mix, voided, unknown, duplicate line, bad amounts", () => {
  const cases = [
    [receipt({ currency: "ZWG" }), "CURRENCY_MISMATCH"],
    [receipt({ allocations: [{ invoice_id: "i1", amount: 115.51 }] }), "ALLOCATION_EXCEEDS_OUTSTANDING"],
    [receipt({ amount: 40 }), "ALLOCATIONS_EXCEED_RECEIPT"],
    [receipt({ allocations: [{ invoice_id: "i1", amount: 10 }, { invoice_id: "i3", amount: 10 }] }), "CLIENT_MISMATCH"],
    [receipt({ allocations: [{ invoice_id: "i4", amount: 10 }] }), "INVOICE_VOIDED"],
    [receipt({ allocations: [{ invoice_id: "nope", amount: 10 }] }), "INVOICE_NOT_FOUND"],
    [receipt({ allocations: [{ invoice_id: "i1", amount: 10 }, { invoice_id: "i1", amount: 10 }] }), "DUPLICATE_INVOICE_IN_SPLIT"],
    [receipt({ amount: 0.001 }), "RECEIPT_AMOUNT_INVALID"],
    [receipt({ allocations: [{ invoice_id: "i1", amount: -5 }] }), "ALLOCATION_AMOUNT_INVALID"],
    [receipt({ reference: " " }), "RECEIPT_REFERENCE_REQUIRED"],
    [receipt({ received_on: "18/12/2026" }), "RECEIPT_DATE_INVALID"],
    [receipt({ allocations: [] }), "ALLOCATIONS_REQUIRED"]
  ];
  for (const [input, code] of cases) assert.ok(codes(previewReceiptAllocation(db(), input)).includes(code), code);
});

test("a reference already recorded is a blocker, so a retry cannot double-allocate", () => {
  const data = db();
  data.invoice_payments.push({ id: "p1", invoice_id: "i1", amount: 50, reference: "fict-rcpt-001" });
  const r = previewReceiptAllocation(data, receipt());
  assert.ok(codes(r).includes("REFERENCE_ALREADY_RECORDED"));
  data.invoice_payments[0].voided_at = "2026-12-18T00:00:00Z";
  assert.ok(!codes(previewReceiptAllocation(data, receipt())).includes("REFERENCE_ALREADY_RECORDED"));
});

test("credit notes count: a credited invoice allows less than its face total", () => {
  const data = db();
  data.invoice_credit_notes.push({ invoice_id: "i1", amount: 15.5, status: "issued" });
  const r = previewReceiptAllocation(data, receipt({ allocations: [{ invoice_id: "i1", amount: 101 }] }));
  assert.ok(codes(r).includes("ALLOCATION_EXCEEDS_OUTSTANDING"));
});

test("the preview is deterministic and garbage input fails closed without throwing", () => {
  const a = previewReceiptAllocation(db(), receipt());
  assert.equal(a.preview_hash, previewReceiptAllocation(db(), receipt()).preview_hash);
  for (const bad of [null, undefined, "x", 7, { allocations: "no" }]) {
    const r = previewReceiptAllocation(db(), bad);
    assert.ok(r.blockers.length > 0 && r.writes.length === 0);
  }
});

// Handler: needs the full checkout (permissions.js, coreController.js).
const controller = await import("../src/controllers/invoiceSettlementController.js").catch(() => null);
test("handler is Admin/Finance only, read-only and unaudited", { skip: !controller && "needs full checkout" }, () => {
  const run = (role) => {
    const data = { ...db(), users: [{ id: "u", role, is_active: true }] };
    const before = JSON.stringify(data);
    const res = { headers: {}, set(k, v) { this.headers[k] = v; return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    let audits = 0;
    controller.previewReceiptAllocationHandler({ db: data, user: { id: "u" }, body: receipt(), store: { audit() { audits++; } } }, res);
    return { res, same: JSON.stringify(data) === before, audits };
  };
  const finance = run("Finance");
  assert.equal(finance.res.body.success, true);
  assert.ok(finance.same && finance.audits === 0);
  assert.equal(run("Sales").res.code, 403);
  assert.equal(run("Technician").res.code, 403);
});
