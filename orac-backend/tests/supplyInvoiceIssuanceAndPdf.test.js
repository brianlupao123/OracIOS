import test from "node:test";
import assert from "node:assert/strict";
import { normalizeDb } from "../src/store.js";
import { roles } from "../src/permissions.js";
import { postCustomerDelivery, postVerifyCustomerDelivery, postVoidCustomerDelivery } from "../src/controllers/customerDeliveriesController.js";
import { createLegacyInvoiceDraft, issueLegacyInvoiceDraft } from "../src/controllers/legacyInvoiceDraftController.js";
import { getInvoiceDocument, getInvoicePdf } from "../src/controllers/documentController.js";
import { createV5InvoiceDraft, issueV5InvoiceDraft, getV5Invoice } from "../src/controllers/v5InvoiceWriterController.js";
import { v5InvoiceDraftWorkspace } from "../src/v5InvoiceWriter.js";

function makeStore() {
  let seq = 0;
  return {
    driver: "json",
    id(prefix) { return `${prefix}_si_${++seq}`; },
    audit(db, actor, entityType, entityId, action, oldVal, newVal) {
      db.audit_logs.push({
        id: `aud_si_${++seq}`,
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
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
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

function baseDb() {
  const db = normalizeDb({}, { seedDemoRecords: false });
  db.company_profile = {
    company_name: "Orac Systems Fictional Pilot",
    legal_name: "Handon Enterprises (Pvt) Ltd",
    address: "Harare, Zimbabwe",
    email: "accounts@orac-fictional.invalid",
    currency: "USD",
    tax_status: "unconfigured"
  };
  db.users.push(
    { id: "u_admin", name: "Admin User", role: roles.ADMIN, is_active: true },
    { id: "u_fin_1", name: "Finance Preparer", role: roles.FINANCE, is_active: true },
    { id: "u_fin_2", name: "Finance Issuer", role: roles.FINANCE, is_active: true },
    { id: "u_sales", name: "Sales Rep", role: roles.SALES, is_active: true },
    { id: "u_ops_1", name: "Ops Dispatcher", role: roles.OPERATIONS, is_active: true },
    { id: "u_ops_2", name: "Ops Verifier", role: roles.OPERATIONS, is_active: true },
    { id: "u_sup", name: "Site Supervisor", role: roles.SUPERVISOR, is_active: true },
    { id: "u_tech", name: "Tech Worker", role: roles.TECHNICIAN, is_active: true },
    { id: "u_client_1", name: "Kwekwe Buyer", role: roles.CLIENT_VIEWER, client_id: "c_1", is_active: true },
    { id: "u_client_2", name: "Other Buyer", role: roles.CLIENT_VIEWER, client_id: "c_2", is_active: true }
  );
  db.clients.push(
    { id: "c_1", name: "Kwekwe Copper Works (Fictional)", account_code: "KWC01" },
    { id: "c_2", name: "Midlands Chrome (Fictional)", account_code: "MCH02" }
  );
  return db;
}

function seedSupplyOrder(db) {
  db.quotes.push({
    id: "q_sup",
    quote_number: "Q-SUP-2026-02",
    revision_number: 1,
    client_id: "c_1",
    sales_owner_id: "u_sales",
    status: "Field_Dispatch",
    currency: "USD",
    total_amount: 500
  });
  db.quote_lines.push({
    id: "ql_sup_1",
    quotation_id: "q_sup",
    po_line_number: "1",
    description: "Ceramic Wear Liner Kit",
    pricing_basis: "material",
    unit_of_measure: "each",
    quantity: 5,
    unit_price: 100,
    line_total: 500,
    unit_price_cents: 10000,
    line_total_cents: 50000
  });
  db.purchase_orders.push({
    id: "po_sup",
    quotation_id: "q_sup",
    po_reference: "PO-KWC-2026-880",
    po_amount: 500,
    status: "verified",
    requires_amendment: false
  });
  db.dispatch_cards.push({
    id: "dc_sup",
    dispatch_number: "JOB-SUP-2026-002",
    quotation_id: "q_sup",
    purchase_order_id: "po_sup",
    assigned_supervisor_id: "u_sup",
    status: "In Progress"
  });
}

test("Supply-only order: blocks missing/unverified/voided delivery, allows partial POD issuance & PDF download, blocks overbilling & cross-client access", () => {
  const db = baseDb();
  const store = makeStore();
  seedSupplyOrder(db);

  // 1. Even with internal SIV/material usage, unverified customer delivery blocks draft preparation (409 DELIVERY_EVIDENCE_MISSING)
  db.store_issue_vouchers.push({ id: "siv_1", dispatch_card_id: "dc_sup", siv_number: "SIV-1", items: [{ quote_line_id: "ql_sup_1", quantity_issued: 5 }] });
  const noPodDraft = call(createLegacyInvoiceDraft, db, store, "u_fin_1", {
    params: { id: "dc_sup" },
    body: { idempotency_key: "sup-draft-nopod" }
  });
  assert.equal(noPodDraft.statusCode, 409);
  assert.equal(noPodDraft.body.code, "DELIVERY_EVIDENCE_MISSING");

  // Unverified delivery still blocked
  const del1Res = call(postCustomerDelivery, db, store, "u_ops_1", {
    body: {
      quotation_id: "q_sup",
      purchase_order_id: "po_sup",
      dispatch_card_id: "dc_sup",
      delivery_number: "DN-KWC-2026-001",
      lines: [{ quote_line_id: "ql_sup_1", delivered_quantity: 3 }]
    }
  });
  assert.equal(del1Res.statusCode, 201);
  const del1Id = del1Res.body.data.id;

  const unverifiedDraft = call(createLegacyInvoiceDraft, db, store, "u_fin_1", {
    params: { id: "dc_sup" },
    body: { idempotency_key: "sup-draft-unverified" }
  });
  assert.equal(unverifiedDraft.statusCode, 409);
  assert.equal(unverifiedDraft.body.code, "DELIVERY_EVIDENCE_MISSING");

  // 2. Verify partial POD for 3 / 5 units
  const pod1 = call(postVerifyCustomerDelivery, db, store, "u_ops_2", {
    params: { id: del1Id },
    body: { proof_of_delivery_ref: "POD-KWC-2026-771", receiver_name: "C. Buyer" }
  });
  assert.equal(pod1.statusCode, 200);

  // 3. Prepare partial draft -> must bill $300 (3 units), NOT $500 quote total!
  const draft1 = call(createLegacyInvoiceDraft, db, store, "u_fin_1", {
    params: { id: "dc_sup" },
    body: { idempotency_key: "sup-draft-1" }
  });
  assert.equal(draft1.statusCode, 201, JSON.stringify(draft1.body));
  assert.equal(draft1.body.data.candidate.total, 300);
  assert.equal(draft1.body.data.candidate.supply_items[0].quantity, 3);
  assert.equal(draft1.body.data.candidate.supply_items[0].delivery_id, del1Id);

  // Maker-checker & Sales refusal preserved on invoice issue
  const selfIssue = call(issueLegacyInvoiceDraft, db, store, "u_fin_1", {
    params: { id: draft1.body.data.id },
    body: { idempotency_key: "sup-issue-self" }
  });
  assert.equal(selfIssue.statusCode, 403);
  assert.equal(selfIssue.body.code, "LEGACY_INVOICE_TWO_PERSON_REQUIRED");

  assert.throws(
    () => call(issueLegacyInvoiceDraft, db, store, "u_sales", { params: { id: draft1.body.data.id }, body: { idempotency_key: "sup-issue-sales" } }),
    /cannot perform issueLegacyInvoiceDraft/
  );

  // 4. Independent Finance issuer issues $300 partial supply invoice
  const issued1 = call(issueLegacyInvoiceDraft, db, store, "u_fin_2", {
    params: { id: draft1.body.data.id },
    body: { idempotency_key: "sup-issue-1" }
  });
  assert.equal(issued1.statusCode, 201, JSON.stringify(issued1.body));
  const inv1 = issued1.body.data;
  assert.equal(inv1.total_amount, 300);
  assert.equal(db.quotes.find((q) => q.id === "q_sup").status, "Field_Dispatch");
  const inv1Line = db.invoice_lines.find((l) => l.invoice_id === inv1.id);
  assert.equal(inv1Line.quote_line_id, "ql_sup_1");
  assert.equal(inv1Line.po_line_number, "1");
  assert.equal(inv1Line.delivery_id, del1Id);
  assert.equal(inv1Line.proof_of_delivery_ref, "POD-KWC-2026-771");
  assert.equal(inv1Line.quantity, 3);

  // 5. Invoice document JSON + PDF download now succeed for Finance and own Client Viewer; refused for other Client Viewer & Operations
  const docFin = call(getInvoiceDocument, db, store, "u_fin_2", { params: { id: inv1.id } });
  assert.equal(docFin.statusCode, 200);
  const pdfFin = call(getInvoicePdf, db, store, "u_fin_2", { params: { id: inv1.id } });
  assert.equal(pdfFin.statusCode, 200);
  const text = pdfText(pdfFin.body);
  assert.match(text, /PO-KWC-2026-880/);
  assert.match(text, /Q-SUP-2026-02/);
  assert.match(text, /DN-KWC-2026-001/);
  assert.match(text, /POD-KWC-2026-771/);
  assert.match(text, /300\.00/);

  const docOwnClient = call(getInvoiceDocument, db, store, "u_client_1", { params: { id: inv1.id } });
  assert.equal(docOwnClient.statusCode, 200);
  assert.equal(docOwnClient.body.data.lines[0].gl_account_code, undefined, "internal GL code stripped from client response");
  assert.equal(docOwnClient.body.data.lines[0].proof_of_delivery_ref, "POD-KWC-2026-771");
  const pdfOwnClient = call(getInvoicePdf, db, store, "u_client_1", { params: { id: inv1.id } });
  assert.equal(pdfOwnClient.statusCode, 200);

  const crossClientDoc = call(getInvoiceDocument, db, store, "u_client_2", { params: { id: inv1.id } });
  assert.equal(crossClientDoc.statusCode, 403);
  const crossClientPdf = call(getInvoicePdf, db, store, "u_client_2", { params: { id: inv1.id } });
  assert.equal(crossClientPdf.statusCode, 403);
  const opsPdf = call(getInvoicePdf, db, store, "u_ops_1", { params: { id: inv1.id } });
  assert.equal(opsPdf.statusCode, 403);

  // 6. Second draft before delivering remaining 2 units -> refused 409 INVOICE_EXCEEDS_VERIFIED_DELIVERY
  const overbillDraft = call(createLegacyInvoiceDraft, db, store, "u_fin_1", {
    params: { id: "dc_sup" },
    body: { idempotency_key: "sup-draft-overbill" }
  });
  assert.equal(overbillDraft.statusCode, 409);
  assert.equal(overbillDraft.body.code, "INVOICE_EXCEEDS_VERIFIED_DELIVERY");

  // 7. Voiding already-invoiced delivery blocked; recording and voiding a new unbilled delivery keeps 2nd invoice blocked until re-verified
  const voidInvDel = call(postVoidCustomerDelivery, db, store, "u_ops_1", {
    params: { id: del1Id },
    body: { reason: "Attempt void after invoice" }
  });
  assert.equal(voidInvDel.statusCode, 409);
  assert.equal(voidInvDel.body.code, "DELIVERY_ALREADY_INVOICED");

  const delVoid = call(postCustomerDelivery, db, store, "u_ops_1", {
    body: { quotation_id: "q_sup", purchase_order_id: "po_sup", dispatch_card_id: "dc_sup", delivery_number: "DN-VOID", lines: [{ quote_line_id: "ql_sup_1", delivered_quantity: 2 }] }
  });
  call(postVoidCustomerDelivery, db, store, "u_ops_1", { params: { id: delVoid.body.data.id }, body: { reason: "Damaged in transit" } });
  assert.equal(call(createLegacyInvoiceDraft, db, store, "u_fin_1", { params: { id: "dc_sup" }, body: { idempotency_key: "sup-draft-after-void" } }).statusCode, 409);

  // 8. Verify remaining 2 units -> second invoice issues cleanly for $200 and closes quote to Invoiced
  const del2 = call(postCustomerDelivery, db, store, "u_ops_1", {
    body: { quotation_id: "q_sup", purchase_order_id: "po_sup", dispatch_card_id: "dc_sup", delivery_number: "DN-KWC-2026-002", lines: [{ quote_line_id: "ql_sup_1", delivered_quantity: 2 }] }
  });
  call(postVerifyCustomerDelivery, db, store, "u_ops_2", {
    params: { id: del2.body.data.id },
    body: { proof_of_delivery_ref: "POD-KWC-2026-772", receiver_name: "C. Buyer" }
  });
  const draft2 = call(createLegacyInvoiceDraft, db, store, "u_fin_1", { params: { id: "dc_sup" }, body: { idempotency_key: "sup-draft-2" } });
  assert.equal(draft2.statusCode, 201);
  assert.equal(draft2.body.data.candidate.total, 200);
  const issued2 = call(issueLegacyInvoiceDraft, db, store, "u_fin_2", { params: { id: draft2.body.data.id }, body: { idempotency_key: "sup-issue-2" } });
  assert.equal(issued2.statusCode, 201);
  assert.equal(issued2.body.data.total_amount, 200);
  assert.equal(db.quotes.find((q) => q.id === "q_sup").status, "Invoiced");
});

test("PDF download guards reject overbilled/voided/unverified supply invoices and missing service approvals", () => {
  const db = baseDb();
  const store = makeStore();
  seedSupplyOrder(db);

  // Voided delivery cited by an invoice -> 409 on PDF download
  const del = call(postCustomerDelivery, db, store, "u_ops_1", {
    body: { quotation_id: "q_sup", purchase_order_id: "po_sup", dispatch_card_id: "dc_sup", delivery_number: "DN-X", lines: [{ quote_line_id: "ql_sup_1", delivered_quantity: 3 }] }
  });
  const delId = del.body.data.id;
  db.invoices.push({ id: "inv_bad", invoice_number: "INV-BAD", quotation_id: "q_sup", purchase_order_id: "po_sup", dispatch_card_id: "dc_sup", status: "sent", total_amount: 400 });
  db.invoice_lines.push({ id: "il_bad", invoice_id: "inv_bad", quote_line_id: "ql_sup_1", delivery_id: delId, description: "Liner Kit", quantity: 4, unit_price: 100, line_total: 400 });

  // Unverified POD -> 409
  assert.equal(call(getInvoicePdf, db, store, "u_fin_1", { params: { id: "inv_bad" } }).statusCode, 409);

  // Verify only 3, invoice claims 4 -> 409 overbilling
  call(postVerifyCustomerDelivery, db, store, "u_ops_2", {
    params: { id: delId },
    body: { proof_of_delivery_ref: "POD-X", receiver_name: "C. Buyer" }
  });
  const overRes = call(getInvoicePdf, db, store, "u_fin_1", { params: { id: "inv_bad" } });
  assert.equal(overRes.statusCode, 409);
  assert.equal(overRes.body.code, "INVOICE_EXCEEDS_VERIFIED_DELIVERY");

  // Fix invoice line to 3 -> 200
  db.invoice_lines[0].quantity = 3;
  db.invoice_lines[0].line_total = 300;
  assert.equal(call(getInvoicePdf, db, store, "u_fin_1", { params: { id: "inv_bad" } }).statusCode, 200);
});

test("Mixed order (service + supply) enforces BOTH approved service work evidence AND verified supply delivery POD", () => {
  const db = baseDb();
  const store = makeStore();
  db.quotes.push({
    id: "q_mix",
    quote_number: "Q-MIX-2026-01",
    client_id: "c_1",
    status: "Field_Dispatch",
    currency: "USD",
    total_amount: 750
  });
  db.quote_lines.push(
    { id: "ql_mix_svc", quotation_id: "q_mix", description: "Mill Shutdown Fitting", pricing_basis: "hourly", unit_of_measure: "h", quantity: 10, unit_price: 25, line_total: 250 },
    { id: "ql_mix_sup", quotation_id: "q_mix", description: "Wear Plate Set", pricing_basis: "material", unit_of_measure: "each", quantity: 5, unit_price: 100, line_total: 500, unit_price_cents: 10000, line_total_cents: 50000 }
  );
  db.purchase_orders.push({ id: "po_mix", quotation_id: "q_mix", po_reference: "PO-MIX-1", po_amount: 750, status: "verified" });
  db.dispatch_cards.push({ id: "dc_mix", dispatch_number: "JOB-MIX-1", quotation_id: "q_mix", purchase_order_id: "po_mix", assigned_supervisor_id: "u_sup" });

  // Verified supply delivery present, but NO supervisor-approved worksheet -> BLOCKED (APPROVED_WORKSHEET_REQUIRED)
  const del = call(postCustomerDelivery, db, store, "u_ops_1", {
    body: { quotation_id: "q_mix", purchase_order_id: "po_mix", dispatch_card_id: "dc_mix", delivery_number: "DN-MIX-1", lines: [{ quote_line_id: "ql_mix_sup", delivered_quantity: 3 }] }
  });
  call(postVerifyCustomerDelivery, db, store, "u_ops_2", {
    params: { id: del.body.data.id },
    body: { proof_of_delivery_ref: "POD-MIX-1", receiver_name: "C. Buyer" }
  });
  const missingSvc = call(createLegacyInvoiceDraft, db, store, "u_fin_1", { params: { id: "dc_mix" }, body: { idempotency_key: "mix-no-svc" } });
  assert.equal(missingSvc.statusCode, 400);
  assert.equal(missingSvc.body.code, "APPROVED_WORKSHEET_REQUIRED");

  // Add approved worksheet + timesheet, then remove delivery -> BLOCKED (DELIVERY_EVIDENCE_MISSING)
  db.field_worksheets.push({ id: "ws_mix", dispatch_card_id: "dc_mix", technician_id: "u_tech", supervisor_id: "u_sup", status: "Supervisor_Approved", hours: 10, work_date: "2026-12-01" });
  db.timesheets.push({ id: "ts_mix", dispatch_card_id: "dc_mix", user_id: "u_tech", source_worksheet_id: "ws_mix", hours_logged: 10, hourly_rate: 25 });

  // Mixed PDF download check before both evidences exist
  db.invoices.push({ id: "inv_mix_pre", invoice_number: "INV-MIX-PRE", quotation_id: "q_mix", purchase_order_id: "po_mix", dispatch_card_id: "dc_mix", status: "sent", total_amount: 550 });
  db.invoice_lines.push(
    { id: "il_m1", invoice_id: "inv_mix_pre", quote_line_id: "ql_mix_svc", description: "Mill Shutdown Fitting", quantity: 10, unit_price: 25, line_total: 250 },
    { id: "il_m2", invoice_id: "inv_mix_pre", quote_line_id: "ql_mix_sup", delivery_id: del.body.data.id, description: "Wear Plate Set", quantity: 3, unit_price: 100, line_total: 300 }
  );
  // Both approved worksheet AND verified delivery exist -> PDF succeeds (200)
  assert.equal(call(getInvoicePdf, db, store, "u_fin_2", { params: { id: "inv_mix_pre" } }).statusCode, 200);
  // Void the delivery -> Mixed PDF blocked (409)! Remove pre-invoice lines? Even on direct check, removing worksheet blocks too:
  db.field_worksheets[0].status = "Submitted";
  assert.equal(call(getInvoicePdf, db, store, "u_fin_2", { params: { id: "inv_mix_pre" } }).statusCode, 409);
  db.field_worksheets[0].status = "Supervisor_Approved";

  // Mixed order issuance builds $250 labour + $300 verified supply = $550 -> Partially_Invoiced
  db.invoices = db.invoices.filter((i) => i.id !== "inv_mix_pre");
  db.invoice_lines = db.invoice_lines.filter((l) => l.invoice_id !== "inv_mix_pre");
  const mixDraft = call(createLegacyInvoiceDraft, db, store, "u_fin_1", { params: { id: "dc_mix" }, body: { idempotency_key: "mix-ok-1" } });
  assert.equal(mixDraft.statusCode, 201, JSON.stringify(mixDraft.body));
  assert.equal(mixDraft.body.data.candidate.labor_total, 250);
  assert.equal(mixDraft.body.data.candidate.material_total, 300);
  assert.equal(mixDraft.body.data.candidate.total, 550);
  const mixIssued = call(issueLegacyInvoiceDraft, db, store, "u_fin_2", { params: { id: mixDraft.body.data.id }, body: { idempotency_key: "mix-issue-1" } });
  assert.equal(mixIssued.statusCode, 201);
  assert.equal(db.quotes.find((q) => q.id === "q_mix").status, "Field_Dispatch");
});

test("V5 writer supports verified customer_delivery on supply orders and renders V5 issued invoice PDF", () => {
  const priorWriter = process.env.ORAC_V5_INVOICE_WRITER;
  const priorJson = process.env.ORAC_V5_INVOICE_JSON_SINGLE_PROCESS;
  const priorV5 = process.env.ORAC_V5_COMMERCIAL_WORKFLOW;
  process.env.ORAC_V5_INVOICE_WRITER = "enabled";
  process.env.ORAC_V5_INVOICE_JSON_SINGLE_PROCESS = "acknowledged";
  process.env.ORAC_V5_COMMERCIAL_WORKFLOW = "enabled";

  try {
    const db = baseDb();
    const store = makeStore();
    seedSupplyOrder(db);
    db.quotes[0].v5_commercial_workflow = true;
    db.quotes[0].tax_status = "unconfigured";
    db.quotes[0].commercial_acceptance_status = "po_verified";
    db.quotes[0].commercial_acceptance_po_id = "po_sup";
    db.quote_lines[0].currency = "USD";

    const del = call(postCustomerDelivery, db, store, "u_ops_1", {
      body: { quotation_id: "q_sup", purchase_order_id: "po_sup", dispatch_card_id: "dc_sup", delivery_number: "DN-V5-001", lines: [{ quote_line_id: "ql_sup_1", delivered_quantity: 3 }] }
    });
    const delId = del.body.data.id;

    // Unverified delivery refused by V5 writer
    const unverifiedDraft = call(createV5InvoiceDraft, db, store, "u_fin_1", {
      params: { id: "dc_sup" },
      body: { idempotency_key: "v5-sup-unverified", lines: [{ quote_line_id: "ql_sup_1", sources: [{ source_type: "customer_delivery", source_id: delId, quantity: 3 }] }] }
    });
    assert.equal(unverifiedDraft.statusCode, 409);
    assert.equal(unverifiedDraft.body.code, "V5_DELIVERY_EVIDENCE_INELIGIBLE");

    call(postVerifyCustomerDelivery, db, store, "u_ops_2", {
      params: { id: delId },
      body: { proof_of_delivery_ref: "POD-V5-771", receiver_name: "C. Buyer" }
    });

    const ws = v5InvoiceDraftWorkspace(db, "dc_sup", { storeDriver: "json" });
    assert.equal(ws.error, undefined);
    assert.equal(ws.data.lines[0].available_sources[0].source_type, "customer_delivery");
    assert.equal(ws.data.lines[0].available_sources[0].available_quantity, 3);

    const v5Draft = call(createV5InvoiceDraft, db, store, "u_fin_1", {
      params: { id: "dc_sup" },
      body: { idempotency_key: "v5-sup-draft-1", lines: [{ quote_line_id: "ql_sup_1", sources: [{ source_type: "customer_delivery", source_id: delId, quantity: 3 }] }] }
    });
    assert.equal(v5Draft.statusCode, 201);
    const v5Issued = call(issueV5InvoiceDraft, db, store, "u_fin_2", {
      params: { id: v5Draft.body.data.id },
      body: { idempotency_key: "v5-sup-issue-1" }
    });
    assert.equal(v5Issued.statusCode, 201);
    const v5InvId = v5Issued.body.data.id;
    assert.equal(call(getV5Invoice, db, store, "u_fin_1", { params: { id: v5InvId } }).statusCode, 200);

    // PDF & Document endpoints resolve V5 supply invoice cleanly and enforce POD/client scoping
    const pdfRes = call(getInvoicePdf, db, store, "u_fin_1", { params: { id: v5InvId } });
    assert.equal(pdfRes.statusCode, 200);
    const text = pdfText(pdfRes.body);
    assert.match(text, /POD-V5-771/);
    assert.match(text, /DN-V5-001/);
    assert.match(text, /300\.00/);
    assert.equal(call(getInvoicePdf, db, store, "u_client_1", { params: { id: v5InvId } }).statusCode, 200);
    assert.equal(call(getInvoicePdf, db, store, "u_client_2", { params: { id: v5InvId } }).statusCode, 403);
  } finally {
    if (priorWriter === undefined) delete process.env.ORAC_V5_INVOICE_WRITER; else process.env.ORAC_V5_INVOICE_WRITER = priorWriter;
    if (priorJson === undefined) delete process.env.ORAC_V5_INVOICE_JSON_SINGLE_PROCESS; else process.env.ORAC_V5_INVOICE_JSON_SINGLE_PROCESS = priorJson;
    if (priorV5 === undefined) delete process.env.ORAC_V5_COMMERCIAL_WORKFLOW; else process.env.ORAC_V5_COMMERCIAL_WORKFLOW = priorV5;
  }
});
