import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import documentsRouter from "../src/modules/documents/routes.js";
import * as docs from "../src/controllers/financeSettlementDocumentsController.js";
import { recordInvoicePayment, voidInvoicePayment } from "../src/controllers/invoiceSettlementController.js";

function makeRes() {
  return {
    statusCode: 200,
    sent: 0,
    contentType: null,
    body: undefined,
    open() {
      if (this.sent > 0) throw new Error("ERR_HTTP_HEADERS_SENT: duplicate response attempted");
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    type(value) {
      this.open();
      this.contentType = value;
      return this;
    },
    json(body) {
      this.open();
      this.sent += 1;
      this.body = body;
      return this;
    },
    send(body) {
      this.open();
      this.sent += 1;
      this.body = body;
      return this;
    }
  };
}

const ALL_12_ROLES = [
  "Admin",
  "Management",
  "Sales",
  "Finance",
  "Operations",
  "Supervisor",
  "Technician",
  "Client Viewer",
  "Procurement & Stores",
  "Fleet & Facilities",
  "HSE & Quality",
  "Human Resources"
];

const ALLOW_SETTLEMENT_DOCS = new Set(["Admin", "Management", "Finance", "Client Viewer"]);

const ACTOR_BY_ROLE = {
  Admin: "u_admin",
  Management: "u_mgmt",
  Sales: "u_sales",
  Finance: "u_fin1",
  Operations: "u_ops",
  Supervisor: "u_sup",
  Technician: "u_tech",
  "Client Viewer": "u_client1",
  "Procurement & Stores": "u_proc",
  "Fleet & Facilities": "u_fleet",
  "HSE & Quality": "u_hse",
  "Human Resources": "u_hr"
};

function makeFixture() {
  return {
    company_profile: {
      company_name: "Orac Systems",
      legal_name: "Handon Enterprises (Pvt) Ltd",
      tax_registration: "TIN-20001234",
      payment_instructions: "Pay USD EFT to First Bank Acc 00112233."
    },
    users: [
      { id: "u_admin", name: "Admin User", role: "Admin", is_active: true },
      { id: "u_mgmt", name: "Manager User", role: "Management", is_active: true },
      { id: "u_sales", name: "Sales User", role: "Sales", is_active: true },
      { id: "u_fin1", name: "Finance One", role: "Finance", is_active: true },
      { id: "u_fin2", name: "Finance Two", role: "Finance", is_active: true },
      { id: "u_ops", name: "Ops User", role: "Operations", is_active: true },
      { id: "u_sup", name: "Sup User", role: "Supervisor", is_active: true },
      { id: "u_tech", name: "Tech User", role: "Technician", is_active: true },
      { id: "u_proc", name: "Proc User", role: "Procurement & Stores", is_active: true },
      { id: "u_fleet", name: "Fleet User", role: "Fleet & Facilities", is_active: true },
      { id: "u_hse", name: "HSE User", role: "HSE & Quality", is_active: true },
      { id: "u_hr", name: "HR User", role: "Human Resources", is_active: true },
      { id: "u_client1", name: "Client One Rep", role: "Client Viewer", is_active: true, client_id: "c1" },
      { id: "u_client2", name: "Client Two Rep", role: "Client Viewer", is_active: true, client_id: "c2" },
      { id: "u_client_noid", name: "Unlinked Client Rep", role: "Client Viewer", is_active: true },
      { id: "u_inactive_fin", name: "Inactive Finance", role: "Finance", is_active: false }
    ],
    clients: [
      { id: "c1", name: "Kwekwe Copper <script>alert(1)</script> Works", account_code: "KWC01", tax_number: "VAT-9901" },
      { id: "c2", name: "Zimplats Rival Operations", account_code: "ZIM02" }
    ],
    quotes: [
      { id: "q1", client_id: "c1", quote_number: "Q-2026-001", currency: "USD", sales_owner_id: "u_sales", status: "Invoiced" },
      { id: "q1_zwg", client_id: "c1", quote_number: "Q-2026-002", currency: "ZWG", sales_owner_id: "u_sales", status: "Invoiced" },
      { id: "q2", client_id: "c2", quote_number: "Q-2026-099", currency: "USD", sales_owner_id: "u_sales", status: "Invoiced" }
    ],
    purchase_orders: [
      { id: "po1", quotation_id: "q1", client_id: "c1", po_reference: "PO-KWC-700", status: "verified", po_amount: 1000 },
      { id: "po1_zwg", quotation_id: "q1_zwg", client_id: "c1", po_reference: "PO-KWC-701Z", status: "verified", po_amount: 5000 },
      { id: "po2", quotation_id: "q2", client_id: "c2", po_reference: "PO-ZIM-800", status: "verified", po_amount: 300 }
    ],
    dispatch_cards: [
      { id: "d1", quotation_id: "q1", dispatch_number: "DC-001" }
    ],
    invoices: [
      {
        id: "inv1",
        quotation_id: "q1",
        purchase_order_id: "po1",
        dispatch_card_id: "d1",
        invoice_number: "INV-2026-001",
        currency: "USD",
        status: "partially_paid",
        total_amount: 1000,
        issued_at: "2026-12-01T08:00:00Z"
      },
      {
        id: "inv_draft",
        quotation_id: "q1",
        purchase_order_id: "po1",
        invoice_number: "INV-DRAFT-99",
        currency: "USD",
        status: "draft",
        total_amount: 999,
        created_at: "2026-12-01T09:00:00Z"
      },
      {
        id: "inv_void",
        quotation_id: "q1",
        purchase_order_id: "po1",
        invoice_number: "INV-VOID-01",
        currency: "USD",
        status: "voided",
        total_amount: 250,
        issued_at: "2026-12-01T07:00:00Z",
        void_reason: "INTERNAL VOID SECRET REASON MUST NOT LEAK"
      },
      {
        id: "inv2",
        quotation_id: "q2",
        purchase_order_id: "po2",
        invoice_number: "INV-C2-001",
        currency: "USD",
        status: "sent",
        total_amount: 300,
        issued_at: "2026-12-01T10:00:00Z"
      }
    ],
    v5_invoices: [
      {
        id: "v5inv1",
        quotation_id: "q1_zwg",
        purchase_order_id: "po1_zwg",
        invoice_number: "INV-ZWG-001",
        currency: "ZWG",
        status: "issued",
        grand_total_cents: 500000,
        issued_at: "2026-12-02T08:00:00Z"
      }
    ],
    invoice_payments: [
      {
        id: "pay1",
        invoice_id: "inv1",
        amount: 400,
        currency: "USD",
        payment_method: "bank_transfer",
        reference: "EFT-REF-001 <img src=x onerror=alert(1)>",
        received_on: "2026-12-03",
        notes: "Internal Finance bank trace memo",
        recorded_by: "u_fin1",
        recorded_at: "2026-12-03T12:00:00Z"
      },
      {
        id: "pay_rev",
        invoice_id: "inv1",
        amount: 150,
        currency: "USD",
        payment_method: "cash",
        reference: "CASH-REV-002",
        received_on: "2026-12-04",
        notes: "Duplicate entry reversed",
        recorded_by: "u_fin1",
        recorded_at: "2026-12-04T09:00:00Z",
        voided_at: "2026-12-04T11:00:00Z",
        voided_by: "u_fin2",
        void_reason: "INTERNAL REVERSAL MEMO SECRET"
      },
      {
        id: "pay_c2",
        invoice_id: "inv2",
        amount: 100,
        currency: "USD",
        payment_method: "card",
        reference: "CARD-C2-001",
        received_on: "2026-12-04",
        recorded_by: "u_fin1"
      }
    ],
    invoice_credit_notes: [
      {
        id: "cn_issued",
        invoice_id: "inv1",
        amount: 100,
        currency: "USD",
        reason: "Agreed rate adjustment on overtime <img src=x onerror=alert(2)>",
        status: "issued",
        prepared_by: "u_fin1",
        prepared_at: "2026-12-02T10:00:00Z",
        issued_by: "u_fin2",
        issued_at: "2026-12-02T14:00:00Z",
        idempotency_key: "idem-cn-1",
        request_hash: "hash-cn-1",
        issue_fingerprint: "fp-cn-1"
      },
      {
        id: "cn_prepared",
        invoice_id: "inv1",
        amount: 50,
        currency: "USD",
        reason: "Pending second approver review",
        status: "prepared",
        prepared_by: "u_fin1",
        prepared_at: "2026-12-05T10:00:00Z",
        idempotency_key: "idem-cn-2"
      },
      {
        id: "cn_c2",
        invoice_id: "inv2",
        amount: 25,
        currency: "USD",
        reason: "Client 2 adjustment",
        status: "issued",
        prepared_by: "u_fin1",
        prepared_at: "2026-12-05T10:00:00Z",
        issued_by: "u_fin2",
        issued_at: "2026-12-05T11:00:00Z"
      }
    ]
  };
}

function invokeHandler(handler, db, userId, id) {
  const res = makeRes();
  handler({ db, user: userId ? { id: userId } : undefined, params: { id }, query: {} }, res);
  return res;
}

const DOC_TARGETS = [
  { name: "client statement", id: "c1", data: "getClientStatementDocument", pdf: "getClientStatementPdf" },
  { name: "payment receipt", id: "pay1", data: "getPaymentReceiptDocument", pdf: "getPaymentReceiptPdf" },
  { name: "credit note", id: "cn_issued", data: "getCreditNoteDocument", pdf: "getCreditNotePdf" }
];

for (const target of DOC_TARGETS) {
  for (const kind of ["data", "pdf"]) {
    test(`${target.name} ${kind}: 12-role matrix & no existence oracle`, () => {
      const db = makeFixture();
      for (const role of ALL_12_ROLES) {
        const res = invokeHandler(docs[target[kind]], db, ACTOR_BY_ROLE[role], target.id);
        const expected = ALLOW_SETTLEMENT_DOCS.has(role) ? 200 : 403;
        assert.equal(res.statusCode, expected, `${role} on ${target.name} ${kind}`);
        assert.equal(res.sent, 1);

        if (!ALLOW_SETTLEMENT_DOCS.has(role)) {
          assert.equal(res.body.success, false);
          // Disallowed roles must receive 403 even on missing IDs (no existence oracle).
          const missing = invokeHandler(docs[target[kind]], db, ACTOR_BY_ROLE[role], "missing-id");
          assert.equal(missing.statusCode, 403, `${role} missing-id ${target.name} ${kind}`);
        }
      }

      // Allowed internal role receives 404 for unknown record ID.
      const notFound = invokeHandler(docs[target[kind]], db, "u_fin1", "does-not-exist");
      assert.equal(notFound.statusCode, 404);
      assert.equal(notFound.body.success, false);

      // Inactive, unknown, unlinked Client Viewer, and unauthenticated requests are refused with 403.
      assert.equal(invokeHandler(docs[target[kind]], db, "u_inactive_fin", target.id).statusCode, 403);
      assert.equal(invokeHandler(docs[target[kind]], db, "missing-user", target.id).statusCode, 403);
      assert.equal(invokeHandler(docs[target[kind]], db, "u_client_noid", target.id).statusCode, 403);
      assert.equal(invokeHandler(docs[target[kind]], db, null, target.id).statusCode, 403);
    });
  }
}

test("cross-client isolation refuses Client Viewer 2 across statements, receipts, and credit notes without leaking client data", () => {
  const db = makeFixture();
  for (const [handlerName, id] of [
    ["getClientStatementDocument", "c1"],
    ["getClientStatementPdf", "c1"],
    ["getPaymentReceiptDocument", "pay1"],
    ["getPaymentReceiptPdf", "pay1"],
    ["getCreditNoteDocument", "cn_issued"],
    ["getCreditNotePdf", "cn_issued"],
    ["getClientStatementDocument", "nonexistent-client"],
    ["getPaymentReceiptDocument", "nonexistent-pay"],
    ["getCreditNoteDocument", "nonexistent-cn"]
  ]) {
    const res = invokeHandler(docs[handlerName], db, "u_client2", id);
    assert.equal(res.statusCode, 403, `u_client2 blocked on ${handlerName}(${id})`);
    assert.equal(JSON.stringify(res.body).includes("Kwekwe"), false);
  }
});

test("D11 Client Statement separates multi-currency totals, excludes drafts/prepared credits/reversed payments, and omits internal void reason", () => {
  const db = makeFixture();
  const financeDoc = invokeHandler(docs.getClientStatementDocument, db, "u_fin1", "c1");
  assert.equal(financeDoc.statusCode, 200);
  const data = financeDoc.body.data;
  assert.equal(data.statement_status, "BALANCE DUE");
  assert.equal(data.summary.active_invoice_count, 2); // inv1 (USD) + v5inv1 (ZWG)
  assert.equal(data.summary.voided_invoice_count, 1); // inv_void separated
  assert.equal(data.summary.payment_count, 1); // pay1 only (pay_rev excluded)
  assert.equal(data.summary.credit_note_count, 1); // cn_issued only (cn_prepared excluded)

  const usd = data.totals_by_currency.find((b) => b.currency === "USD");
  const zwg = data.totals_by_currency.find((b) => b.currency === "ZWG");
  assert.deepEqual(
    { invoiced: usd.invoiced_amount, credited: usd.credited_amount, paid: usd.paid_amount, due: usd.outstanding_balance },
    { invoiced: 1000, credited: 100, paid: 400, due: 500 }
  );
  assert.deepEqual(
    { invoiced: zwg.invoiced_amount, credited: zwg.credited_amount, paid: zwg.paid_amount, due: zwg.outstanding_balance },
    { invoiced: 5000, credited: 0, paid: 0, due: 5000 }
  );

  // Voided invoice listed with zero void_reason exposure, and draft invoice excluded completely.
  const serialized = JSON.stringify(data);
  assert.equal(serialized.includes("INV-DRAFT-99"), false);
  assert.equal(serialized.includes("cn_prepared"), false);
  assert.equal(serialized.includes("CASH-REV-002"), false);
  assert.equal(serialized.includes("INTERNAL VOID SECRET REASON"), false);
  assert.equal(data.voided_invoices[0].invoice_number, "INV-VOID-01");

  const pdfRes = invokeHandler(docs.getClientStatementPdf, db, "u_client1", "c1");
  assert.equal(pdfRes.statusCode, 200);
  assert.equal(pdfRes.contentType, "application/pdf");
  const pdfText = pdfRes.body.toString("latin1");
  assert.match(pdfText, /Customer Statement of Account/i);
  assert.match(pdfText, /\/Logo Do/);
  assert.match(pdfText, /USD 500\.00/);
  assert.match(pdfText, /ZWG 5,000\.00/);
  assert.equal(pdfText.includes("<script>alert(1)</script>"), false);
  assert.equal(pdfText.includes("INTERNAL VOID SECRET REASON"), false);
});

test("D12 Payment Receipt renders settlement balances, watermarks reversals, and redacts internal memos from Client Viewer", () => {
  const db = makeFixture();

  const clientData = invokeHandler(docs.getPaymentReceiptDocument, db, "u_client1", "pay1");
  assert.equal(clientData.statusCode, 200);
  assert.equal(clientData.body.data.status, "RECORDED");
  assert.equal(clientData.body.data.settlement.outstanding_amount, 500);
  assert.equal("notes" in clientData.body.data, false);
  assert.equal("recorded_by_user" in clientData.body.data, false);

  const reversedClientPdf = invokeHandler(docs.getPaymentReceiptPdf, db, "u_client1", "pay_rev");
  assert.equal(reversedClientPdf.statusCode, 200);
  const clientPdfStr = reversedClientPdf.body.toString("latin1");
  assert.match(clientPdfStr, /REVERSED PAYMENT RECEIPT/);
  assert.match(clientPdfStr, /Customer Receipt/);
  assert.equal(clientPdfStr.includes("Remittance"), false);
  assert.equal(clientPdfStr.includes("INTERNAL REVERSAL MEMO SECRET"), false);
  assert.equal(clientPdfStr.includes("Duplicate entry reversed"), false);

  const reversedFinancePdf = invokeHandler(docs.getPaymentReceiptPdf, db, "u_fin1", "pay_rev");
  assert.equal(reversedFinancePdf.statusCode, 200);
  assert.match(reversedFinancePdf.body.toString("latin1"), /INTERNAL REVERSAL MEMO SECRET/);
});

test("D12 current advice follows one stored payment through partial settlement, payoff, reversal and reference reuse", () => {
  const db = makeFixture();
  let sequence = 0;
  const store = { id: () => `receipt-${++sequence}`, audit() {} };
  const actor = { db, store, user: { id: "u_fin1" } };
  const record = (amount, key) => {
    const res = makeRes();
    recordInvoicePayment({
      ...actor, params: { id: "inv1" }, idempotencyKey: key,
      body: { amount, payment_method: "cash", reference: "BANK-42", received_on: "2026-12-07" }
    }, res);
    assert.equal(res.statusCode, 201);
    return res.body.data.id;
  };
  const read = (id) => invokeHandler(docs.getPaymentReceiptDocument, db, "u_client1", id).body.data;
  const firstId = record(123.45, "first");
  const snapshot = structuredClone(db);
  assert.deepEqual(read(firstId).allocation, {
    invoice_id: "inv1", invoice_number: "INV-2026-001", currency: "USD",
    applied_amount: 123.45, unallocated_amount: 0, other_active_receipts: 400,
    balance_excluding_receipt: 500, remaining_balance: 376.55
  });
  const pdf = invokeHandler(docs.getPaymentReceiptPdf, db, "u_client1", firstId).body.toString("latin1");
  for (const text of ["Customer Receipt", "Payment Allocation Advice", "BANK-42", firstId,
    "INV-2026-001", "USD 123.45", "USD 400.00", "USD 500.00", "USD 376.55", "Unallocated", "USD 0.00"]) {
    assert.ok(pdf.includes(text), text);
  }
  assert.doesNotMatch(pdf, /bank trace memo|u_fin1|idempotency|request_hash|CASH-REV|CARD-C2/);
  assert.deepEqual(db, snapshot);

  const reversal = makeRes();
  voidInvoicePayment({ ...actor, params: { id: "inv1", paymentId: firstId }, body: { reason: "internal only" } }, reversal);
  assert.equal(reversal.statusCode, 200);
  assert.equal(read(firstId).allocation.remaining_balance, 500);
  assert.equal(read(firstId).allocation.applied_amount, 0);
  assert.equal(read(firstId).allocation.unallocated_amount, null);
  const replacementId = record(500, "replacement");
  assert.notEqual(replacementId, firstId);
  assert.equal(read(firstId).status, "REVERSED");
  assert.equal(read(firstId).allocation.other_active_receipts, 900);
  assert.equal(read(firstId).allocation.remaining_balance, 0);
  assert.equal(read(replacementId).allocation.applied_amount, 500);
  assert.equal(read(replacementId).allocation.remaining_balance, 0);
  const reversedPdf = invokeHandler(docs.getPaymentReceiptPdf, db, "u_client1", firstId).body.toString("latin1");
  assert.match(reversedPdf, /REVERSED PAYMENT RECEIPT/);
  assert.match(reversedPdf, /USD 0\.00/);
  assert.ok(reversedPdf.includes(firstId));
  assert.ok(!reversedPdf.includes(replacementId));
  assert.doesNotMatch(reversedPdf, /internal only/);
});

test("D12 does not invent a currency, silently mix currencies or display impossible allocations", () => {
  for (const change of [
    (db) => { db.invoice_payments[0].currency = "ZWG"; },
    (db) => { db.invoice_payments[0].currency = null; },
    (db) => { db.invoices[0].currency = null; db.quotes[0].currency = null; },
    (db) => { db.invoice_credit_notes[0].currency = "ZWG"; },
    (db) => { db.invoice_payments[0].amount = 900.01; },
    (db) => { db.invoice_payments[0].amount = 0.001; },
    (db) => { db.invoice_payments[0].invoice_id = "missing"; }
  ]) {
    const db = makeFixture();
    change(db);
    const data = invokeHandler(docs.getPaymentReceiptDocument, db, "u_fin1", "pay1").body.data;
    assert.equal(data.allocation, null);
    assert.equal(data.settlement, null);
    const pdf = invokeHandler(docs.getPaymentReceiptPdf, db, "u_fin1", "pay1").body.toString("latin1");
    assert.ok(data.allocation_unavailable);
    assert.doesNotMatch(pdf, /Remaining Invoice Balance|This Payment Allocation/);
  }
});

test("D12 uses stable fallback IDs, rejects ambiguous receipts and refuses conflicting client links", () => {
  const db = makeFixture();
  db.invoice_payments[0].reference = "  ";
  db.invoices[0].invoice_number = null;
  const read = () => invokeHandler(docs.getPaymentReceiptDocument, db, "u_client1", "pay1");
  assert.equal(read().body.data.receipt_number, "pay1");
  assert.equal(read().body.data.allocation.invoice_number, "inv1");
  db.invoice_payments.push({ ...db.invoice_payments[2], id: "pay1" });
  assert.equal(read().statusCode, 403);
  db.invoice_payments.pop();
  db.invoices[0].client_id = "c2";
  for (const user of ["u_client1", "u_client2"]) {
    assert.equal(invokeHandler(docs.getPaymentReceiptDocument, db, user, "pay1").statusCode, 403);
    assert.equal(invokeHandler(docs.getPaymentReceiptPdf, db, user, "pay1").statusCode, 403);
  }
});

test("D13 Credit Note enforces issued gate (409 draft for Client Viewer), strips internal preparer IDs, and sanitizes XSS", () => {
  const db = makeFixture();

  // Client Viewer cannot view an unissued prepared credit note (409); Finance gets watermarked draft PDF (200).
  const clientDraftPdf = invokeHandler(docs.getCreditNotePdf, db, "u_client1", "cn_prepared");
  assert.equal(clientDraftPdf.statusCode, 409);
  const clientDraftDoc = invokeHandler(docs.getCreditNoteDocument, db, "u_client1", "cn_prepared");
  assert.equal(clientDraftDoc.statusCode, 409);

  const financeDraftPdf = invokeHandler(docs.getCreditNotePdf, db, "u_fin1", "cn_prepared");
  assert.equal(financeDraftPdf.statusCode, 200);
  assert.match(financeDraftPdf.body.toString("latin1"), /DRAFT CREDIT NOTE - NOT ISSUED/);

  // Issued credit note is accessible to Client Viewer 1 with sanitized text and zero secret fields.
  const clientIssuedDoc = invokeHandler(docs.getCreditNoteDocument, db, "u_client1", "cn_issued");
  assert.equal(clientIssuedDoc.statusCode, 200);
  assert.equal("prepared_by_user" in clientIssuedDoc.body.data, false);
  assert.equal("idempotency_key" in clientIssuedDoc.body.data, false);
  assert.equal(clientIssuedDoc.body.data.settlement.remaining_outstanding, 500);

  const clientIssuedPdf = invokeHandler(docs.getCreditNotePdf, db, "u_client1", "cn_issued");
  assert.equal(clientIssuedPdf.statusCode, 200);
  const pdfStr = clientIssuedPdf.body.toString("latin1");
  assert.match(pdfStr, /\/Logo Do/);
  assert.match(pdfStr, /-USD 100\.00/);
  assert.equal(pdfStr.includes("<img src=x"), false);
  assert.equal(pdfStr.includes("u_fin1"), false);
});

test("Express documentsRouter mounts all six D11-D13 endpoints end-to-end", async () => {
  const db = makeFixture();
  const app = express();
  app.use((req, _res, next) => {
    req.db = db;
    req.user = { id: req.headers["x-test-user"] };
    next();
  });
  app.use("/api", documentsRouter);

  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}/api`;
    for (const [path, actorId, expectedStatus] of [
      ["/documents/client-statements/c1.pdf", "u_fin1", 200],
      ["/documents/client-statements/c1.pdf?password=query-secret-ignored", "u_fin1", 200],
      ["/document-data/client-statements/c1", "u_client1", 200],
      ["/documents/payment-receipts/pay1.pdf", "u_fin1", 200],
      ["/document-data/payment-receipts/pay1", "u_sales", 403],
      ["/documents/credit-notes/cn_issued.pdf", "u_client1", 200],
      ["/documents/credit-notes/cn_prepared.pdf", "u_client1", 409]
    ]) {
      const res = await fetch(`${base}${path}`, { headers: { "x-test-user": actorId } });
      assert.equal(res.status, expectedStatus, `${path} as ${actorId}`);
      if (path.includes("?password=")) {
        const bytes = Buffer.from(await res.arrayBuffer());
        assert.equal(bytes.subarray(0, 5).toString("ascii"), "%PDF-");
        assert.doesNotMatch(bytes.toString("latin1"), /\/Encrypt/);
      }
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
