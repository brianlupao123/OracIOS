import assert from "node:assert/strict";
import test from "node:test";
import { generateControlledPdf, layoutControlledDocument } from "../src/pdfGenerator.js";
import * as w2 from "../src/controllers/wave2DocumentsController.js";
import * as docs from "../src/controllers/documentController.js";
import { CLIENT_FORBIDDEN_KEYS } from "../src/clientAllowlist.js";

function makeRes() {
  return {
    statusCode: 200,
    sent: 0,
    contentType: null,
    body: undefined,
    open() { if (this.sent > 0) throw new Error("Second response attempted"); },
    status(c) { this.statusCode = c; return this; },
    type(t) { this.open(); this.contentType = t; return this; },
    json(b) { this.open(); this.sent += 1; this.body = b; return this; },
    send(b) { this.open(); this.sent += 1; this.body = b; return this; }
  };
}

function run(handler, db, userId, id, query = {}) {
  const r = makeRes();
  handler({ db, user: userId ? { id: userId } : undefined, params: { id }, query }, r);
  return r;
}

const ALL_8_ROLES = ["Admin", "Management", "Sales", "Finance", "Operations", "Supervisor", "Technician", "Client Viewer"];
const actorFor = {
  Admin: "admin",
  Management: "mgmt",
  Sales: "sales",
  Finance: "finance",
  Operations: "ops",
  Supervisor: "sup1",
  Technician: "tech1",
  "Client Viewer": "cli1_user"
};

function wave2Fixture() {
  return {
    company_profile: {
      company_name: "Orac Systems Demo",
      legal_name: "Handon Enterprises Demo Ltd",
      tax_registration: "TPIN-DEMO-9001",
      payment_instructions: "EFT Demo Bank Acc 100200300 (Test Only)"
    },
    users: [
      { id: "admin", name: "Admin Demo", role: "Admin", is_active: true },
      { id: "mgmt", name: "Management Demo", role: "Management", is_active: true },
      { id: "sales", name: "Sales Demo", role: "Sales", is_active: true },
      { id: "finance", name: "Finance Demo", role: "Finance", is_active: true },
      { id: "ops", name: "Ops Demo", role: "Operations", is_active: true },
      { id: "sup1", name: "Sup One", role: "Supervisor", is_active: true },
      { id: "sup2", name: "Sup Two", role: "Supervisor", is_active: true },
      { id: "tech1", name: "Tech One", role: "Technician", trade: "Fitter", is_active: true, hourly_rate: 999 },
      { id: "cli1_user", name: "Client One Viewer", role: "Client Viewer", client_id: "c1", is_active: true },
      { id: "cli2_user", name: "Client Two Viewer", role: "Client Viewer", client_id: "c2", is_active: true },
      { id: "cli_noid", name: "Unbound Client", role: "Client Viewer", is_active: true },
      { id: "inactive", name: "Inactive", role: "Admin", is_active: false }
    ],
    clients: [
      { id: "c1", name: "Training Mining Client", account_code: "ACCT-001", tax_number: "CLI-TIN-01", is_active: true },
      { id: "c2", name: "Other Mining Client", account_code: "ACCT-002", is_active: true }
    ],
    mine_sites: [{ id: "ms1", name: "Training Mine" }],
    plants: [{ id: "pl1", mine_site_id: "ms1", name: "Crusher Plant" }],
    plant_sections: [{ id: "ps1", plant_id: "pl1", name: "Primary Section" }],
    equipment_tags: [{ id: "eq1", plant_section_id: "ps1", tag_code: "CRU-01" }],
    leads: [{ id: "lead_1", reference: "REQ-DEMO-004", created_at: "2026-12-01T08:00:00Z" }],
    quotes: [{
      id: "q_split",
      quote_number: "QT-DEMO-014",
      revision_number: 2,
      client_id: "c1",
      equipment_tag_id: "eq1",
      source_lead_id: "lead_1",
      sales_owner_id: "sales",
      approved_by: "mgmt",
      approved_at: "2026-12-02T09:00:00Z",
      department: "Engineering",
      status: "Field_Dispatch",
      currency: "USD",
      tax_status: "taxable",
      applied_tax_rate: 0.1,
      pre_tax_total_cents: 130000,
      discount_percent: 0,
      net_subtotal_cents: 130000,
      tax_total_cents: 13000,
      grand_total_cents: 143000,
      total_amount: 1430,
      scope_summary: "Inspection and calibration plus kit supply.",
      created_at: "2026-12-01T10:00:00Z"
    }],
    quote_lines: [
      {
        id: "ql_srv", quotation_id: "q_split", po_line_number: 10, description: "Inspection and alignment",
        pricing_basis: "hourly", unit_of_measure: "h", quantity: 10, unit_price: 100, unit_price_cents: 10000, line_total_cents: 100000, unit_cost_cents: 4500, margin_percent: 55
      },
      {
        id: "ql_sup", quotation_id: "q_split", po_line_number: 20, catalog_item_id: "cat_kit", description: "Training item kit",
        pricing_basis: "material", unit_of_measure: "each", quantity: 5, unit_price: 60, unit_price_cents: 6000, line_total_cents: 30000, cost_type: "material", unit_cost_cents: 3000
      }
    ],
    purchase_orders: [{
      id: "po_1", quotation_id: "q_split", po_reference: "PO-DEMO-204", po_amount: 1300, status: "verified",
      verified_by: "finance", verified_at: "2026-12-02T11:00:00Z", date_received: "2026-12-02"
    }],
    dispatch_cards: [{
      id: "dc_1", dispatch_number: "JOB-DEMO-010", quotation_id: "q_split", purchase_order_id: "po_1",
      equipment_tag_id: "eq1", assigned_supervisor_id: "sup1", assigned_technician_ids: ["tech1"],
      scheduled_start: "2026-12-05", scheduled_end: "2026-12-06", created_by: "ops", status: "active"
    }],
    pre_dispatch_ppe_checklists: [{ id: "ppe1", dispatch_card_id: "dc_1", status: "passed" }],
    toolbox_talks: [{ id: "tb1", dispatch_card_id: "dc_1" }],
    jsa_records: [],
    field_worksheets: [{
      id: "ws_1", dispatch_card_id: "dc_1", technician_id: "tech1", quote_line_id: "ql_srv",
      work_date: "2026-12-05", hours: 7, hours_breakdown: { normal: 6, ot_15: 1, ot_20: 0 },
      activity: "Aligned main drive shaft and recorded clearances", status: "Supervisor_Approved",
      approved_by: "sup1", supervisor_comment: "Internal note not for client",
      client_acknowledgement: { signer_name: "Client Site Lead", signer_role: "Client Viewer", acknowledged_at: "2026-12-05T16:00:00Z", evidence_reference: "ACK-1" }
    }],
    worksheet_registers: [{
      id: "reg_1", reference: "WKS-DEMO-009", status: "Approved",
      scope: { client_id: "c1", quote_id: "q_split", purchase_order_id: "po_1" },
      roster: [{ key: "r1", technician_id: "tech1" }],
      lines: [{ roster_key: "r1", date: "2026-12-05", worksheet_id: "ws_1", normal: 6, ot_15: 1, ot_20: 0 }],
      exceptions: []
    }],
    material_usage: [{ id: "mu1", dispatch_card_id: "dc_1", description: "Bearing Grease Cartridge", quantity_used: 2, unit_of_measure: "tube", total_cost: 999 }],
    delivery_notes: [{
      id: "dn_verified", delivery_number: "DN-DEMO-011", dispatch_card_id: "dc_1", purchase_order_id: "po_1", quotation_id: "q_split",
      dispatch_from: "Training Stores", deliver_to: "Training Mine > Receiving Bay", delivery_date: "2026-12-06",
      status: "verified", verified: true, proof_of_delivery_ref: "POD-DEMO-011", receiver_name: "Demo Receiver", verified_at: "2026-12-06T12:00:00Z",
      lines: [{ quote_line_id: "ql_sup", po_line_number: 20, description: "Training item kit", delivered_quantity: 2 }]
    }, {
      id: "dn_pending", delivery_number: "DN-PENDING-012", dispatch_card_id: "dc_1", purchase_order_id: "po_1", quotation_id: "q_split",
      status: "pending", lines: [{ quote_line_id: "ql_sup", delivered_quantity: 3 }]
    }],
    invoices: [{
      id: "inv_1", invoice_number: "INV-DEMO-001", dispatch_card_id: "dc_1", purchase_order_id: "po_1", quotation_id: "q_split",
      client_id: "c1", currency: "USD", status: "Paid", total_amount: 400, grand_total_cents: 40000, due_date: "2027-01-05", created_at: "2026-12-06T14:00:00Z"
    }],
    invoice_lines: [{ id: "il_1", invoice_id: "inv_1", quote_line_id: "ql_srv", description: "Inspection and alignment (Phase 1)", quantity: 4, unit_of_measure: "h", unit_price: 100, line_total: 400 }],
    v5_invoice_drafts: [{
      id: "v5draft_1", dispatch_card_id: "dc_1", purchase_order_id: "po_1", status: "prepared", prepared_at: "2026-12-06T15:00:00Z",
      candidate: { currency: "USD", pre_tax_total_cents: 30000, grand_total_cents: 33000, lines: [{ quote_line_id: "ql_srv", description: "Inspection Phase 2", quantity: 3, unit_price_cents: 10000, line_total_cents: 30000 }] }
    }]
  };
}

function containsForbiddenKey(obj) {
  if (!obj || typeof obj !== "object") return null;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const hit = containsForbiddenKey(item);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(obj)) {
    if (CLIENT_FORBIDDEN_KEYS.has(k)) return k;
    const hit = containsForbiddenKey(v);
    if (hit) return hit;
  }
  return null;
}

test("Wave 2 RBAC matrix: Readiness Pack, Invoice Preview, Order Ack, Delivery Note, and Finance Schedule PDF", () => {
  const matrix = [
    { name: "readiness-pack", id: "q_split", data: w2.getInvoiceReadinessPackDocument, pdf: w2.getInvoiceReadinessPackPdf, allow: ["Admin", "Management", "Finance"] },
    { name: "invoice-preview-draft", id: "v5draft_1", data: w2.getInvoicePreviewDocument, pdf: w2.getInvoicePreviewPdf, allow: ["Admin", "Management", "Finance"] },
    { name: "invoice-preview-issued", id: "inv_1", data: w2.getInvoicePreviewDocument, pdf: w2.getInvoicePreviewPdf, allow: ["Admin", "Management", "Finance", "Client Viewer"] },
    { name: "order-ack", id: "q_split", data: w2.getOrderAcknowledgmentDocument, pdf: w2.getOrderAcknowledgmentPdf, allow: ["Admin", "Management", "Sales", "Finance", "Operations", "Client Viewer"] },
    { name: "delivery-note-verified", id: "dn_verified", data: w2.getDeliveryNoteDocument, pdf: w2.getDeliveryNotePdf, allow: ["Admin", "Management", "Operations", "Finance", "Supervisor", "Client Viewer"] }
  ];

  for (const entry of matrix) {
    for (const kind of ["data", "pdf"]) {
      for (const role of ALL_8_ROLES) {
        const res = run(entry[kind], wave2Fixture(), actorFor[role], entry.id);
        const expected = entry.allow.includes(role) ? 200 : 403;
        assert.equal(res.statusCode, expected, `${role} on ${entry.name} ${kind}`);
        if (expected === 403) {
          assert.equal(run(entry[kind], wave2Fixture(), actorFor[role], "nonexistent").statusCode, 403, "no existence oracle");
        }
      }
      assert.equal(run(entry[kind], wave2Fixture(), "inactive", entry.id).statusCode, 403);
      assert.equal(run(entry[kind], wave2Fixture(), undefined, entry.id).statusCode, 403);
    }
  }

  // Finance Schedule PDF strictly Admin & Finance only
  for (const role of ALL_8_ROLES) {
    const res = run(w2.getFinanceSchedulePdf, wave2Fixture(), actorFor[role], undefined, {});
    assert.equal(res.statusCode, ["Admin", "Finance"].includes(role) ? 200 : 403, `${role} on finance-schedule.pdf`);
  }

  // Tenant isolation & unverified delivery guard for Client Viewer
  assert.equal(run(w2.getOrderAcknowledgmentDocument, wave2Fixture(), "cli2_user", "q_split").statusCode, 403);
  assert.equal(run(w2.getDeliveryNotePdf, wave2Fixture(), "cli2_user", "dn_verified").statusCode, 403);
  assert.equal(run(w2.getDeliveryNotePdf, wave2Fixture(), "cli1_user", "dn_pending").statusCode, 409);
  assert.equal(run(w2.getDeliveryNotePdf, wave2Fixture(), "sup2", "dn_verified").statusCode, 403, "unassigned supervisor blocked");
});

test("Client-facing Wave 2 JSON and upgraded PDFs leak zero forbidden internal cost/rate/comment keys", () => {
  const db = wave2Fixture();
  const ackRes = run(w2.getOrderAcknowledgmentDocument, db, "cli1_user", "q_split");
  assert.equal(ackRes.statusCode, 200);
  assert.equal(containsForbiddenKey(ackRes.body.data), null);

  const dnRes = run(w2.getDeliveryNoteDocument, db, "cli1_user", "dn_verified");
  assert.equal(dnRes.statusCode, 200);
  assert.equal(containsForbiddenKey(dnRes.body.data), null);

  const invPrevRes = run(w2.getInvoicePreviewDocument, db, "cli1_user", "inv_1");
  assert.equal(invPrevRes.statusCode, 200);
  assert.equal(containsForbiddenKey(invPrevRes.body.data), null);

  const wsPdf = run(docs.getWorksheetPdf, db, "cli1_user", "ws_1");
  assert.equal(wsPdf.statusCode, 200);
  const wsText = wsPdf.body.toString("latin1");
  assert.ok(!wsText.includes("Internal note not for client"), "supervisor_comment omitted for Client Viewer");
  assert.ok(wsText.includes("WKS-DEMO-009"), "register coverage surfaced cleanly");
});

test("Readiness Pack, Invoice Preview watermark/placeholders, Delivery Note POD vs Placeholder, and Schedule PDF", () => {
  const db = wave2Fixture();

  const packRes = run(w2.getInvoiceReadinessPackDocument, db, "finance", "q_split");
  assert.equal(packRes.statusCode, 200);
  assert.equal(packRes.body.data.order.approved_net_amount, 1300);
  assert.equal(packRes.body.data.order.issued_net_amount, 400);
  assert.equal(packRes.body.data.order.remaining_net_amount, 900);
  assert.equal(packRes.body.data.po_verification.po_reference, "PO-DEMO-204");

  const packPdf = run(w2.getInvoiceReadinessPackPdf, db, "finance", "q_split");
  assert.equal(packPdf.statusCode, 200);
  const packText = packPdf.body.toString("latin1");
  assert.match(packText, /PACK-QT-DEMO-014/);
  assert.match(packText, /PO-DEMO-204/);

  // Draft Invoice Preview PDF must carry watermark + explicit placeholders when unconfigured
  const draftPdf = run(w2.getInvoicePreviewPdf, db, "finance", "v5draft_1");
  assert.equal(draftPdf.statusCode, 200);
  const draftText = draftPdf.body.toString("latin1");
  assert.match(draftText, /PREVIEW - NOT FOR PAYMENT/);
  assert.match(draftText, /TPIN-DEMO-9001/);

  // Verified partial delivery note shows 5 ordered / 2 delivered / 3 outstanding & GRN distinction
  const dnPdf = run(w2.getDeliveryNotePdf, db, "ops", "dn_verified");
  assert.equal(dnPdf.statusCode, 200);
  const dnText = dnPdf.body.toString("latin1");
  assert.match(dnText, /DN-DEMO-011/);
  assert.match(dnText, /POD-DEMO-011/);
  assert.match(dnText, /3 unit\\\(s\\\) remain outstanding/);

  // Order without any delivery_notes entry gets explicit Design Placeholder PDF
  const dbNoDn = wave2Fixture();
  dbNoDn.delivery_notes = [];
  const placeholderDnPdf = run(w2.getDeliveryNotePdf, dbNoDn, "ops", "q_split");
  assert.equal(placeholderDnPdf.statusCode, 200);
  assert.match(placeholderDnPdf.body.toString("latin1"), /DESIGN PLACEHOLDER - PENDING POD/);

  // Printable Finance Schedule PDF
  const schedPdf = run(w2.getFinanceSchedulePdf, db, "finance", undefined, {});
  assert.equal(schedPdf.statusCode, 200);
  assert.match(schedPdf.body.toString("latin1"), /QT-DEMO-014/);

  // Upgraded Quotation & Job Card PDFs
  const qPdf = run(docs.getQuotePdf, db, "sales", "q_split");
  assert.equal(qPdf.statusCode, 200);
  const qText = qPdf.body.toString("latin1");
  assert.match(qText, /Rev 2/);
  assert.match(qText, /REQ-DEMO-004/);
  assert.match(qText, /Management Demo/);

  const jcPdf = run(docs.getJobCardPdf, db, "sup1", "dc_1");
  assert.equal(jcPdf.statusCode, 200);
  const jcText = jcPdf.body.toString("latin1");
  assert.match(jcText, /Tech One \\\(Fitter\\\)/);
  assert.match(jcText, /1 recorded/);
});

test("Pagination, repeated table headers, long text wrapping, and multi-page watermark rendering", () => {
  const longLines = Array.from({ length: 42 }, (_, i) => [
    `Item ${i + 1}: Long multi-line maintenance scope description validating clean table row wrapping across A4 boundaries`,
    "each",
    String(i + 1),
    "USD 100.00",
    "USD 0.00",
    "USD 100.00",
    "USD 0.00",
    "USD 100.00"
  ]);
  const model = {
    documentType: "INVOICE_PREVIEW",
    documentTypeLabel: "Invoice Preview",
    documentNumber: "PREVIEW-MULTI-42",
    status: "Draft",
    watermark: "PREVIEW - NOT FOR PAYMENT",
    company: { name: "Orac Systems", legalName: "Handon Enterprises (Pvt) Ltd" },
    generatedAt: "2026-12-06",
    headerMeta: [{ label: "Null Field", value: "Not configured", placeholder: true }],
    sections: [{
      type: "table",
      heading: "Multi-Page Line Items",
      columns: [
        { label: "Description", weight: 3 },
        { label: "Unit", weight: 0.7 },
        { label: "Qty", weight: 0.6, align: "right" },
        { label: "Unit Price", weight: 1, align: "right" },
        { label: "Disc", weight: 0.7, align: "right" },
        { label: "Excl. Tax", weight: 1, align: "right" },
        { label: "Tax", weight: 0.7, align: "right" },
        { label: "Incl. Tax", weight: 1, align: "right" }
      ],
      rows: longLines
    }]
  };

  const layout = layoutControlledDocument(model);
  assert.ok(layout.pageCount >= 2, `Expected multi-page layout, got ${layout.pageCount}`);
  for (const page of layout.pages) {
    assert.ok(page.ops.some((op) => op.type === "watermark" && op.text === "PREVIEW - NOT FOR PAYMENT"), "Watermark present on every page");
    assert.ok(page.ops.some((op) => op.type === "text" && op.text === "Description"), "Column header repeated on every page");
  }
  const buf = generateControlledPdf(model);
  assert.equal(buf.subarray(0, 5).toString("ascii"), "%PDF-");
  assert.match(buf.toString("latin1"), /Page 2 of/);
});
