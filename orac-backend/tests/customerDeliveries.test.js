import test from "node:test";
import assert from "node:assert/strict";
import { normalizeDb, SCHEMA_COLLECTIONS } from "../src/store.js";
import { roles } from "../src/permissions.js";
import { buildFinanceOpenOrders } from "../src/financeOpenOrders.js";
import { getDeliveryNotePdf, getDeliveryNoteDocument } from "../src/controllers/wave2DocumentsController.js";
import {
  getCustomerDeliveries,
  postCustomerDelivery,
  postVerifyCustomerDelivery,
  postCorrectCustomerDelivery,
  postVoidCustomerDelivery
} from "../src/controllers/customerDeliveriesController.js";

function makeStore() {
  let seq = 0;
  return {
    id(p) { return `${p}_pod_${++seq}`; },
    audit(db, actor, entityType, entityId, action, oldVal, newVal) {
      db.audit_logs.push({
        id: `aud_pod_${++seq}`,
        actor_id: actor?.id || null,
        entity_type: entityType,
        entity_id: entityId,
        action,
        old_values: oldVal,
        new_values: newVal,
        created_at: new Date().toISOString()
      });
    }
  };
}

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    status(c) { this.statusCode = c; return this; },
    header(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    type(v) { this.headers["content-type"] = v; return this; },
    json(b) { this.body = b; return this; },
    send(b) { this.body = b; return this; }
  };
}

function call(fn, db, store, userId, { body = {}, params = {}, query = {} } = {}) {
  const res = makeRes();
  fn({ db, store, user: { id: userId }, body, params, query }, res);
  return res;
}

function pdfText(buf) {
  return Buffer.from(buf).toString("latin1").replace(/\\\(/g, "(").replace(/\\\)/g, ")").replace(/\\\\/g, "\\");
}

function makeFixtureDb() {
  const db = normalizeDb({}, { seedDemoRecords: false });
  db.users = [
    { id: "u_admin", name: "Admin A", role: roles.ADMIN, is_active: true },
    { id: "u_ops_1", name: "Ops Creator", role: roles.OPERATIONS, is_active: true },
    { id: "u_ops_2", name: "Ops Verifier", role: roles.OPERATIONS, is_active: true },
    { id: "u_fin", name: "Finance User", role: roles.FINANCE, is_active: true },
    { id: "u_sales", name: "Sales User", role: roles.SALES, is_active: true },
    { id: "u_tech", name: "Tech User", role: roles.TECHNICIAN, is_active: true },
    { id: "u_hr", name: "HR User", role: roles.HR, is_active: true },
    { id: "u_client_1", name: "Kwekwe Buyer", role: roles.CLIENT_VIEWER, client_id: "c_1", is_active: true },
    { id: "u_client_2", name: "Other Buyer", role: roles.CLIENT_VIEWER, client_id: "c_2", is_active: true }
  ];
  db.clients.push(
    { id: "c_1", name: "Kwekwe Copper Fictional" },
    { id: "c_2", name: "Midlands Chrome Fictional" }
  );
  db.quotes.push(
    { id: "q_draft", quote_number: "Q-DRAFT-1", client_id: "c_1", status: "Draft", total_amount: 500 },
    { id: "q_pend", quote_number: "Q-PEND-1", client_id: "c_1", status: "Field_Dispatch", currency: "USD", total_amount: 100 },
    { id: "q_sup", quote_number: "Q-SUP-10", client_id: "c_1", status: "Field_Dispatch", currency: "USD", total_amount: 500 },
    { id: "q_other", quote_number: "Q-OTHER-2", client_id: "c_2", status: "Field_Dispatch", currency: "USD", total_amount: 200 }
  );
  db.quote_lines.push(
    { id: "ql_pend_1", quotation_id: "q_pend", description: "Seal Kit", pricing_basis: "material", unit_of_measure: "each", quantity: 1, unit_price: 100, line_total: 100, unit_price_cents: 10000, line_total_cents: 10000 },
    { id: "ql_sup_5", quotation_id: "q_sup", description: "Wear Liner Kit", pricing_basis: "material", unit_of_measure: "each", quantity: 5, unit_price: 100, line_total: 500, unit_price_cents: 10000, line_total_cents: 50000 },
    { id: "ql_other_2", quotation_id: "q_other", description: "Valve Assembly", pricing_basis: "material", unit_of_measure: "each", quantity: 2, unit_price: 100, line_total: 200, unit_price_cents: 10000, line_total_cents: 20000 }
  );
  db.purchase_orders.push(
    { id: "po_pending", quotation_id: "q_pend", po_reference: "PO-PEND", po_amount: 100, status: "pending" },
    { id: "po_sup", quotation_id: "q_sup", po_reference: "PO-SUP-10", po_amount: 500, status: "verified" },
    { id: "po_other", quotation_id: "q_other", po_reference: "PO-OTH-2", po_amount: 200, status: "verified" }
  );
  db.dispatch_cards.push(
    { id: "dc_sup", dispatch_number: "JOB-SUP-10", quotation_id: "q_sup", purchase_order_id: "po_sup" },
    { id: "dc_other", dispatch_number: "JOB-OTH-2", quotation_id: "q_other", purchase_order_id: "po_other" }
  );
  return db;
}

test("customer_deliveries is registered in SCHEMA_COLLECTIONS and gated by RBAC", () => {
  assert.ok(SCHEMA_COLLECTIONS.includes("customer_deliveries"));
  const db = makeFixtureDb();
  const store = makeStore();

  for (const uid of ["u_sales", "u_fin", "u_tech", "u_hr", "u_client_1"]) {
    assert.throws(() => call(postCustomerDelivery, db, store, uid, { body: {} }), /cannot perform manageCustomerDeliveries/);
  }
});

test("POD lifecycle: partial link, duplicate/excess refusal, unverified excluded, verification unlocks billing & Delivery Note PDF", () => {
  const db = makeFixtureDb();
  const store = makeStore();

  // Unverified PO rejected
  const unverifiedPo = call(postCustomerDelivery, db, store, "u_ops_1", {
    body: { quotation_id: "q_pend", purchase_order_id: "po_pending", lines: [{ quote_line_id: "ql_pend_1", delivered_quantity: 1 }] }
  });
  assert.equal(unverifiedPo.statusCode, 409);
  assert.equal(unverifiedPo.body.code, "DELIVERY_PO_NOT_VERIFIED");

  // Cross-order line rejected
  const wrongLine = call(postCustomerDelivery, db, store, "u_ops_1", {
    body: { quotation_id: "q_sup", purchase_order_id: "po_sup", lines: [{ quote_line_id: "ql_other_2", delivered_quantity: 1 }] }
  });
  assert.equal(wrongLine.statusCode, 404);
  assert.equal(wrongLine.body.code, "DELIVERY_LINE_NOT_FOUND");

  // Record 3/5 partial delivery (recorded_unverified)
  const payload3 = {
    quotation_id: "q_sup",
    purchase_order_id: "po_sup",
    dispatch_card_id: "dc_sup",
    delivery_number: "DN-KWC-001",
    deliver_to: "Kwekwe North Receiving Bay",
    idempotency_key: "del-k1",
    lines: [{ quote_line_id: "ql_sup_5", delivered_quantity: 3 }]
  };
  const created1 = call(postCustomerDelivery, db, store, "u_ops_1", { body: payload3 });
  assert.equal(created1.statusCode, 201);
  assert.equal(created1.body.data.status, "recorded_unverified");
  assert.equal(created1.body.data.proof_of_delivery_verified, false);
  const delId1 = created1.body.data.id;

  // Idempotent replay vs reused key conflict
  const replay = call(postCustomerDelivery, db, store, "u_ops_1", { body: payload3 });
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.body.idempotent_replay, true);
  assert.equal(replay.body.data.id, delId1);

  const conflictKey = call(postCustomerDelivery, db, store, "u_ops_1", {
    body: { ...payload3, lines: [{ quote_line_id: "ql_sup_5", delivered_quantity: 2 }] }
  });
  assert.equal(conflictKey.statusCode, 409);
  assert.equal(conflictKey.body.code, "IDEMPOTENCY_KEY_REUSED");

  // Duplicate external delivery number refused
  const dupRef = call(postCustomerDelivery, db, store, "u_ops_1", {
    body: { ...payload3, idempotency_key: "del-k2", lines: [{ quote_line_id: "ql_sup_5", delivered_quantity: 1 }] }
  });
  assert.equal(dupRef.statusCode, 409);
  assert.equal(dupRef.body.code, "DELIVERY_REFERENCE_DUPLICATE");

  // Unverified delivery MUST NOT count toward delivered_quantity or clear DELIVERY_EVIDENCE_MISSING!
  const beforeVerify = buildFinanceOpenOrders(db).orders.find((o) => o.order_id === "q_sup");
  assert.equal(beforeVerify.lines[0].evidence.delivered_quantity, 0);
  assert.equal(beforeVerify.evidence_status, "missing_delivery_evidence");
  assert.equal(beforeVerify.next_action, "Record delivery evidence");

  // Unverified Delivery Note PDF carries UNVERIFIED watermark and 0 verified delivered quantity
  const unverifiedPdf = call(getDeliveryNotePdf, db, store, "u_fin", { params: { id: delId1 } });
  assert.equal(unverifiedPdf.statusCode, 200);
  assert.match(pdfText(unverifiedPdf.body), /UNVERIFIED DELIVERY DRAFT/);

  // Creator cannot self-verify
  const selfVerify = call(postVerifyCustomerDelivery, db, store, "u_ops_1", {
    params: { id: delId1 },
    body: { proof_of_delivery_ref: "POD-001", receiver_name: "Kwekwe Buyer" }
  });
  assert.equal(selfVerify.statusCode, 403);
  assert.equal(selfVerify.body.code, "DELIVERY_TWO_PERSON_VERIFY_REQUIRED");

  // Wrong Client Viewer cannot verify
  const wrongClient = call(postVerifyCustomerDelivery, db, store, "u_client_2", {
    params: { id: delId1 },
    body: { proof_of_delivery_ref: "POD-001", receiver_name: "Other Buyer" }
  });
  assert.equal(wrongClient.statusCode, 403);
  assert.equal(wrongClient.body.code, "CUSTOMER_DELIVERY_CLIENT_FORBIDDEN");

  // Missing proof fails
  const noProof = call(postVerifyCustomerDelivery, db, store, "u_ops_2", {
    params: { id: delId1 },
    body: { proof_of_delivery_ref: "" }
  });
  assert.equal(noProof.statusCode, 400);
  assert.equal(noProof.body.code, "DELIVERY_POD_PROOF_REQUIRED");

  // Independent verifier confirms POD!
  const verified = call(postVerifyCustomerDelivery, db, store, "u_ops_2", {
    params: { id: delId1 },
    body: { proof_of_delivery_ref: "POD-SIGNED-771", receiver_name: "C. Buyer" }
  });
  assert.equal(verified.statusCode, 200);
  assert.equal(verified.body.data.status, "verified");
  assert.equal(verified.body.data.proof_of_delivery_verified, true);
  assert.equal(verified.body.data.verified_by, "u_ops_2");

  // Billing readiness now reflects 3 verified delivered, 2 remaining, PARTIAL_DELIVERY_EVIDENCE
  const afterVerify = buildFinanceOpenOrders(db).orders.find((o) => o.order_id === "q_sup");
  assert.equal(afterVerify.lines[0].evidence.delivered_quantity, 3);
  assert.equal(afterVerify.lines[0].evidence.delivery_status, "partial_delivery");
  assert.equal(afterVerify.evidence_status, "partial_evidence");

  // Excess second delivery (>2 remaining) refused
  const excess = call(postCustomerDelivery, db, store, "u_ops_1", {
    body: { quotation_id: "q_sup", purchase_order_id: "po_sup", delivery_number: "DN-KWC-002", lines: [{ quote_line_id: "ql_sup_5", delivered_quantity: 3 }] }
  });
  assert.equal(excess.statusCode, 409);
  assert.equal(excess.body.code, "DELIVERY_QUANTITY_EXCEEDS_ORDERED");

  // Customer Delivery Note PDF lookup by ORDER ID resolves this verified record with zero placeholder watermark!
  const dnJson = call(getDeliveryNoteDocument, db, store, "u_client_1", { params: { id: "q_sup" } });
  assert.equal(dnJson.statusCode, 200);
  assert.equal(dnJson.body.data.delivery_number, "DN-KWC-001");
  assert.equal(dnJson.body.data.proof_of_delivery_ref, "POD-SIGNED-771");
  const dnPdf = call(getDeliveryNotePdf, db, store, "u_fin", { params: { id: "q_sup" } });
  const text = pdfText(dnPdf.body);
  assert.match(text, /DN-KWC-001/);
  assert.match(text, /POD-SIGNED-771/);
  assert.doesNotMatch(text, /DESIGN PLACEHOLDER/);
  assert.doesNotMatch(text, /UNVERIFIED DELIVERY DRAFT/);
});

test("Correction & Void handle capacity release, re-verification gate, and invoiced immutability", () => {
  const db = makeFixtureDb();
  const store = makeStore();

  const d1 = call(postCustomerDelivery, db, store, "u_ops_1", {
    body: { quotation_id: "q_sup", purchase_order_id: "po_sup", delivery_number: "DN-CORR-1", lines: [{ quote_line_id: "ql_sup_5", delivered_quantity: 4 }] }
  });
  const id1 = d1.body.data.id;
  call(postVerifyCustomerDelivery, db, store, "u_client_1", {
    params: { id: id1 },
    body: { proof_of_delivery_ref: "POD-A1", receiver_name: "Kwekwe Buyer" }
  });
  assert.equal(buildFinanceOpenOrders(db).orders.find((o) => o.order_id === "q_sup").lines[0].evidence.delivered_quantity, 4);

  // Correct delivery down from 4 to 2 -> supersedes DN-CORR-1 and requires fresh POD!
  const corr = call(postCorrectCustomerDelivery, db, store, "u_ops_1", {
    params: { id: id1 },
    body: { reason: "Recount showed 2 units returned on truck", lines: [{ quote_line_id: "ql_sup_5", delivered_quantity: 2 }] }
  });
  assert.equal(corr.statusCode, 201);
  const id2 = corr.body.data.replacement.id;
  assert.equal(db.customer_deliveries.find((d) => d.id === id1).status, "superseded");
  // Until id2 is verified, verified delivered_quantity drops back to 0!
  assert.equal(buildFinanceOpenOrders(db).orders.find((o) => o.order_id === "q_sup").lines[0].evidence.delivered_quantity, 0);

  // Verify corrected delivery -> counts 2, and leaves 3 remaining capacity!
  call(postVerifyCustomerDelivery, db, store, "u_ops_2", {
    params: { id: id2 },
    body: { proof_of_delivery_ref: "POD-A2-REVISED", receiver_name: "Kwekwe Buyer" }
  });
  assert.equal(buildFinanceOpenOrders(db).orders.find((o) => o.order_id === "q_sup").lines[0].evidence.delivered_quantity, 2);

  // Void id2 -> drops back to 0 verified delivered and unlocks full 5-unit quota
  const voided = call(postVoidCustomerDelivery, db, store, "u_ops_1", {
    params: { id: id2 },
    body: { reason: "Duplicate shipment entry" }
  });
  assert.equal(voided.statusCode, 200);
  assert.equal(voided.body.data.status, "voided");
  assert.equal(buildFinanceOpenOrders(db).orders.find((o) => o.order_id === "q_sup").lines[0].evidence.delivered_quantity, 0);

  // Full 5 units can now be cleanly delivered!
  const d3 = call(postCustomerDelivery, db, store, "u_ops_1", {
    body: { quotation_id: "q_sup", purchase_order_id: "po_sup", delivery_number: "DN-FULL-5", lines: [{ quote_line_id: "ql_sup_5", delivered_quantity: 5 }] }
  });
  assert.equal(d3.statusCode, 201);
  call(postVerifyCustomerDelivery, db, store, "u_client_1", {
    params: { id: d3.body.data.id },
    body: { proof_of_delivery_ref: "POD-FULL-5", receiver_name: "Kwekwe Buyer" }
  });
  const finalOrder = buildFinanceOpenOrders(db).orders.find((o) => o.order_id === "q_sup");
  assert.equal(finalOrder.lines[0].evidence.delivered_quantity, 5);
  assert.equal(finalOrder.evidence_status, "ready");

  // Once invoiced with delivery_id, voiding is blocked!
  db.invoices.push({ id: "inv_lock", status: "issued", purchase_order_id: "po_sup", total_amount: 500 });
  db.invoice_lines.push({ id: "il_lock", invoice_id: "inv_lock", quote_line_id: "ql_sup_5", delivery_id: d3.body.data.id, line_total: 500 });
  const blockedVoid = call(postVoidCustomerDelivery, db, store, "u_ops_1", {
    params: { id: d3.body.data.id },
    body: { reason: "Cannot void billed" }
  });
  assert.equal(blockedVoid.statusCode, 409);
  assert.equal(blockedVoid.body.code, "DELIVERY_ALREADY_INVOICED");

  // Client scoping check on GET /customer-deliveries
  const client1List = call(getCustomerDeliveries, db, store, "u_client_1");
  const client2List = call(getCustomerDeliveries, db, store, "u_client_2");
  assert.ok(client1List.body.data.some((d) => d.delivery_number === "DN-FULL-5"));
  assert.equal(client2List.body.data.length, 0);
});
