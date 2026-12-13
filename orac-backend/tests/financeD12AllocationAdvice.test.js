import test from "node:test";
import assert from "node:assert/strict";
import { normalizeDb } from "../src/store.js";
import { roles } from "../src/permissions.js";
import { recordInvoicePayment, voidInvoicePayment } from "../src/controllers/invoiceSettlementController.js";
import { settlementSummary } from "../src/invoiceSettlement.js";

// D12 Remittance / payment allocation advice — proves current ORAC behaviour against
// Sage Pastel's Customer Receipts / Payment Allocation model using fictional fixtures only.
// See ORAC_PASTEL_BENCHMARK_CLAUDE_RETURN_20261213.md for the live Sage-side benchmark this
// complements, and ORAC_FINANCE_D12_D15_D16_CLAUDE_RETURN_20261213.md for the gap writeup.

function makeStore() {
  let seq = 0;
  return { id: (prefix) => `${prefix}_d12_${++seq}`, audit() {} };
}

function makeRes() {
  return {
    statusCode: 200, headers: {}, body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
    set(k, v) { this.headers[k.toLowerCase()] = v; return this; }
  };
}

function call(fn, db, store, userId, { body = {}, params = {}, idempotencyKey } = {}) {
  const res = makeRes();
  fn({ db, store, user: { id: userId }, body, params, idempotencyKey }, res);
  return res;
}

function seedDb() {
  const db = normalizeDb({}, { seedDemoRecords: false });
  db.users.push({ id: "u_fin", role: roles.FINANCE, full_name: "Finance User", is_active: true });
  db.clients.push({ id: "c_1", name: "Fictional Client One" });
  db.invoices.push(
    { id: "inv_a", invoice_number: "INV-D12-A", client_id: "c_1", status: "sent", total_amount: 600, generated_at: "2026-12-01T00:00:00Z" },
    { id: "inv_b", invoice_number: "INV-D12-B", client_id: "c_1", status: "sent", total_amount: 400, generated_at: "2026-12-02T00:00:00Z" }
  );
  return db;
}

test("D12: a partial payment leaves the invoice listed open with the exact remaining balance (matches Sage partial-allocation behaviour)", () => {
  const db = seedDb();
  const store = makeStore();
  const fin = db.users.find((u) => u.role === roles.FINANCE);

  const res = call(recordInvoicePayment, db, store, fin.id, {
    params: { id: "inv_a" },
    idempotencyKey: "d12-partial-1",
    body: { amount: 250, payment_method: "eft", reference: "D12-REC-0001", received_on: "2026-12-05" }
  });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.settlement.paid_amount, 250);
  assert.equal(res.body.settlement.outstanding_amount, 350);

  const summary = settlementSummary(db, db.invoices.find((i) => i.id === "inv_a"));
  assert.equal(summary.outstanding_amount, 350, "stored allocation must trace to the exact remaining balance");
  assert.equal(db.invoices.find((i) => i.id === "inv_a").status, "partially_paid");
});

test("D12: a payment spread across multiple invoices requires one ORAC payment call per invoice, each independently capped — there is no single 'receipt' record spanning both", () => {
  const db = seedDb();
  const store = makeStore();
  const fin = db.users.find((u) => u.role === roles.FINANCE);

  // Sage would let one receipt of 500 settle 300 of inv_a and 200 of inv_b under one receipt reference.
  // ORAC's recordInvoicePayment is invoice-scoped (req.params.id is a single invoice), so the same
  // business receipt must be entered as two separate invoice_payments rows with two references —
  // there is no shared "receipt" entity linking them. Prove this structurally:
  const toA = call(recordInvoicePayment, db, store, fin.id, {
    params: { id: "inv_a" }, idempotencyKey: "d12-split-a",
    body: { amount: 300, payment_method: "eft", reference: "D12-REC-0002-A", received_on: "2026-12-06" }
  });
  const toB = call(recordInvoicePayment, db, store, fin.id, {
    params: { id: "inv_b" }, idempotencyKey: "d12-split-b",
    body: { amount: 200, payment_method: "eft", reference: "D12-REC-0002-B", received_on: "2026-12-06" }
  });
  assert.equal(toA.statusCode, 201);
  assert.equal(toB.statusCode, 201);
  assert.notEqual(toA.body.data.reference, toB.body.data.reference, "no shared receipt reference ties the two allocations together");
  assert.equal(db.invoice_payments.filter((p) => p.reference.startsWith("D12-REC-0002")).length, 2, "two independent rows, not one receipt with two allocations");

  assert.equal(settlementSummary(db, db.invoices.find((i) => i.id === "inv_a")).outstanding_amount, 300);
  assert.equal(settlementSummary(db, db.invoices.find((i) => i.id === "inv_b")).outstanding_amount, 200);
});

test("D12: ORAC has no 'on account' / unapplied-balance capture — a payment that would leave money unallocated is rejected outright, not parked", () => {
  const db = seedDb();
  const store = makeStore();
  const fin = db.users.find((u) => u.role === roles.FINANCE);

  // Sage lets a receipt exceed the open items and shows the remainder "on account" / unallocated.
  // ORAC rejects any amount above the single invoice's outstanding balance — there is no code path
  // that stores an unapplied remainder anywhere.
  const overpay = call(recordInvoicePayment, db, store, fin.id, {
    params: { id: "inv_b" }, idempotencyKey: "d12-overpay",
    body: { amount: 450, payment_method: "eft", reference: "D12-REC-0003", received_on: "2026-12-07" }
  });
  assert.equal(overpay.statusCode, 409);
  assert.equal(overpay.body.code, "PAYMENT_EXCEEDS_OUTSTANDING");
  assert.equal(db.invoice_payments.filter((p) => p.reference === "D12-REC-0003").length, 0, "nothing was stored — the excess is not parked as an unapplied/on-account amount anywhere");
});

test("D12: a reversed (voided) payment restores the invoice's outstanding balance and is traceable in settlement history", () => {
  const db = seedDb();
  const store = makeStore();
  const fin = db.users.find((u) => u.role === roles.FINANCE);

  const paid = call(recordInvoicePayment, db, store, fin.id, {
    params: { id: "inv_a" }, idempotencyKey: "d12-void-1",
    body: { amount: 600, payment_method: "eft", reference: "D12-REC-0004", received_on: "2026-12-08" }
  });
  assert.equal(paid.body.settlement.outstanding_amount, 0);

  const voided = call(voidInvoicePayment, db, store, fin.id, {
    params: { id: "inv_a", paymentId: paid.body.data.id },
    body: { reason: "Fictional reversal for D12 proof" }
  });
  assert.equal(voided.statusCode, 200);
  assert.equal(voided.body.settlement.outstanding_amount, 600, "reversal restores the exact prior balance");
  assert.ok(voided.body.data.voided_at && voided.body.data.void_reason, "reversal is traceable, not a silent delete");
});
