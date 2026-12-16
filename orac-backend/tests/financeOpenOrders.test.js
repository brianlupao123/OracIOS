import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import apiRouter from "../src/router.js";
import { createStore } from "../src/store.js";
import { persistenceMiddleware } from "../src/persistenceMiddleware.js";
import { generateToken } from "../src/middleware/auth.js";
import { roles } from "../src/permissions.js";
import { buildFinanceOpenOrders, exportFinanceOpenOrdersCsv } from "../src/financeOpenOrders.js";
import { createV5ClientSupervisorContact, recordV5PaperSignature, confirmV5Timesheet } from "../src/controllers/v5SignatureController.js";
import { v5SignatureState } from "../src/v5SignatureEvidence.js";
import { contactBody, paperBody } from "./helpers/v5SignatureFixture.js";

function rememberV5Env() {
  return {
    ORAC_V5_COMMERCIAL_WORKFLOW: process.env.ORAC_V5_COMMERCIAL_WORKFLOW,
    ORAC_V5_INVOICE_WRITER: process.env.ORAC_V5_INVOICE_WRITER,
    ORAC_V5_INVOICE_JSON_SINGLE_PROCESS: process.env.ORAC_V5_INVOICE_JSON_SINGLE_PROCESS
  };
}

function restoreV5Env(prev) {
  for (const [k, v] of Object.entries(prev)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

async function withApi(seedFn, callback) {
  const dir = mkdtempSync(join(tmpdir(), "orac-open-orders-"));
  const store = createStore(join(dir, "db.json"));
  const { db, release } = await store.read({ lock: true });
  seedFn(db);
  await store.write(db, release);

  const app = express();
  app.use(express.json());
  app.use("/api", persistenceMiddleware(store));
  app.use("/api", apiRouter);
  app.use((err, _req, res, _next) => {
    res.status(err.status || 500).json({ success: false, message: err.message });
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api`;
  const req = async (path, actor, opts = {}) => {
    const token = actor ? generateToken(actor) : null;
    const res = await fetch(`${baseUrl}${path}`, {
      ...opts,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(opts.headers || {})
      }
    });
    const ct = res.headers.get("content-type") || "";
    const body = ct.includes("application/json") ? await res.json() : await res.text();
    return { status: res.status, body, headers: res.headers };
  };

  try {
    await callback({ baseUrl, req, store });
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
}

function callSync(handler, db, userId, reqParts = {}) {
  const res = {
    statusCode: 200,
    body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; }
  };
  handler({
    db,
    user: { id: userId },
    params: reqParts.params || {},
    body: reqParts.body || {},
    store: { id: (p) => `${p}_${Math.random().toString(36).slice(2, 8)}`, audit() {} }
  }, res);
  return res;
}

test("Cases 1 & 2 (HTTP + V5 Writer): 10 units @ USD 100 split 4 -> 3 -> 3 leaves remaining balance even when paid, prevents overbilling", async () => {
  const prev = rememberV5Env();
  process.env.ORAC_V5_COMMERCIAL_WORKFLOW = "enabled";
  process.env.ORAC_V5_INVOICE_WRITER = "enabled";
  process.env.ORAC_V5_INVOICE_JSON_SINGLE_PROCESS = "acknowledged";

  const actors = {
    admin: { id: "u_admin_1", role: roles.ADMIN, is_active: true, name: "Admin User", email: "admin@fx.invalid" },
    finance: { id: "u_fin_1", role: roles.FINANCE, is_active: true, name: "Finance User", email: "fin@fx.invalid" },
    sales: { id: "u_sales_1", role: roles.SALES, is_active: true, name: "Sales User", email: "sales@fx.invalid" },
    supervisor: { id: "u_sup_1", role: roles.SUPERVISOR, is_active: true, name: "Supervisor User", email: "sup@fx.invalid" },
    tech: { id: "u_tech_1", role: roles.TECHNICIAN, is_active: true, name: "Tech User", email: "tech@fx.invalid" }
  };

  try {
    await withApi((db) => {
      db.company_profile = { v5_commercial_policy: { client_signature_methods: ["paper_attested"] } };
      db.users = Object.values(actors);
      db.clients = [{ id: "cli_fx_1", name: "Fictional Customer A", account_code: "DEMO-001", is_active: true }];
      db.quotes = [{
        id: "q_fx_1",
        quote_number: "QT-DEMO-014",
        revision_number: 2,
        client_id: "cli_fx_1",
        status: "Field_Dispatch",
        currency: "USD",
        tax_status: "unconfigured",
        pre_tax_total_cents: 100000,
        net_subtotal_cents: 100000,
        total_amount: 1000,
        v5_commercial_workflow: true,
        commercial_acceptance_status: "po_verified",
        commercial_acceptance_po_id: "po_fx_1",
        department: "Service",
        sales_owner_id: actors.sales.id,
        created_at: "2026-12-01T08:00:00Z"
      }];
      db.quote_lines = [{
        id: "ql_fx_10",
        quotation_id: "q_fx_1",
        description: "Inspection and alignment",
        pricing_basis: "hourly",
        unit_of_measure: "h",
        quantity: 10,
        unit_price: 100,
        unit_price_cents: 10000,
        line_total: 1000,
        line_total_cents: 100000,
        currency: "USD"
      }];
      db.purchase_orders = [{
        id: "po_fx_1",
        quotation_id: "q_fx_1",
        po_reference: "PO-DEMO-204",
        po_amount: 1000,
        status: "verified",
        date_received: "2026-12-01"
      }];
      db.dispatch_cards = [{
        id: "dc_fx_1",
        dispatch_number: "JOB-DEMO-010",
        quotation_id: "q_fx_1",
        purchase_order_id: "po_fx_1",
        assigned_supervisor_id: actors.supervisor.id,
        assigned_technician_ids: [actors.tech.id],
        status: "active"
      }];
      db.field_worksheets = [{
        id: "ws_fx_1",
        dispatch_card_id: "dc_fx_1",
        technician_id: actors.tech.id,
        quote_line_id: "ql_fx_10",
        work_date: "2026-12-02",
        hours: 10,
        hours_breakdown: { normal: 10, ot_15: 0, ot_20: 0 },
        status: "Supervisor_Approved",
        timesheet_version: 2,
        superseded_by: null
      }];
      db.worksheet_registers = [{
        id: "reg_fx_1",
        reference: "WKS-DEMO-009",
        status: "Approved",
        scope: { client_id: "cli_fx_1", quote_id: "q_fx_1", purchase_order_id: "po_fx_1", project_title: "Demo" },
        roster: [{ key: "r1", technician_id: actors.tech.id, display_name: "Tech User" }],
        lines: [{ roster_key: "r1", date: "2026-12-02", worksheet_id: "ws_fx_1", normal: 10, ot_15: 0, ot_20: 0 }],
        exceptions: []
      }];

      // V5 verify worksheet signature cleanly using existing controller flow
      const c = callSync(createV5ClientSupervisorContact, db, actors.sales.id, {
        params: { id: "dc_fx_1" },
        body: contactBody()
      });
      assert.equal(c.statusCode, 201);
      const p = callSync(recordV5PaperSignature, db, actors.sales.id, {
        params: { id: "ws_fx_1" },
        body: paperBody(c.body.data.id, { worker_name_on_paper: "Tech User", custodian_user_id: actors.admin.id, received_date: "2026-12-03" })
      });
      assert.equal(p.statusCode, 201);
      const sig = v5SignatureState(db, db.field_worksheets[0]);
      const conf = callSync(confirmV5Timesheet, db, actors.supervisor.id, {
        params: { id: "ws_fx_1" },
        body: { evidence_id: sig.evidence.id, hours_hash: sig.current_hash, attest: true }
      });
      assert.equal(conf.statusCode, 201);
    }, async ({ req, store }) => {
      // Invoice 1: 4 units (USD 400)
      const d1 = await req("/dispatch_cards/dc_fx_1/v5-invoice-drafts", actors.finance, {
        method: "POST",
        body: JSON.stringify({
          idempotency_key: "draft-split-4",
          lines: [{ quote_line_id: "ql_fx_10", sources: [{ source_type: "field_worksheet", source_id: "ws_fx_1", quantity: 4 }] }]
        })
      });
      assert.equal(d1.status, 201);
      const i1 = await req(`/v5-invoice-drafts/${d1.body.data.id}/issue`, actors.admin, {
        method: "POST",
        body: JSON.stringify({ idempotency_key: "issue-split-4" })
      });
      assert.equal(i1.status, 201);

      // Invoice 2: 3 units (USD 300)
      const d2 = await req("/dispatch_cards/dc_fx_1/v5-invoice-drafts", actors.finance, {
        method: "POST",
        body: JSON.stringify({
          idempotency_key: "draft-split-3a",
          lines: [{ quote_line_id: "ql_fx_10", sources: [{ source_type: "field_worksheet", source_id: "ws_fx_1", quantity: 3 }] }]
        })
      });
      assert.equal(d2.status, 201);
      const i2 = await req(`/v5-invoice-drafts/${d2.body.data.id}/issue`, actors.admin, {
        method: "POST",
        body: JSON.stringify({ idempotency_key: "issue-split-3a" })
      });
      assert.equal(i2.status, 201);

      // Record both issued invoices as PAID — order must STILL remain partially_billed with USD 300 remaining!
      const { db, release } = await store.read({ lock: true });
      db.invoice_payments.push(
        { id: "pay_1", invoice_id: i1.body.data.id, amount: 400, currency: "USD", payment_method: "bank_transfer", reference: "PMT-400", received_on: "2026-12-03" },
        { id: "pay_2", invoice_id: i2.body.data.id, amount: 300, currency: "USD", payment_method: "bank_transfer", reference: "PMT-300", received_on: "2026-12-03" }
      );
      await store.write(db, release);

      const midRes = await req("/finance/open-orders", actors.finance);
      assert.equal(midRes.status, 200);
      const orderMid = midRes.body.data.orders[0];
      assert.equal(orderMid.approved_net_amount, 1000);
      assert.equal(orderMid.issued_net_amount, 700);
      assert.equal(orderMid.remaining_net_amount, 300);
      assert.equal(orderMid.billing_status, "partially_billed");
      assert.equal(orderMid.settlement_status, "paid");
      assert.equal(orderMid.is_open, true);
      assert.equal(orderMid.invoice_numbers.length, 2);
      assert.equal(orderMid.lines[0].remaining_quantity, 3);
      assert.equal(orderMid.lines[0].allocations.length, 2);

      // Invoice 3: final 3 units (USD 300) + duplicate replay check
      const d3 = await req("/dispatch_cards/dc_fx_1/v5-invoice-drafts", actors.finance, {
        method: "POST",
        body: JSON.stringify({
          idempotency_key: "draft-split-3b",
          lines: [{ quote_line_id: "ql_fx_10", sources: [{ source_type: "field_worksheet", source_id: "ws_fx_1", quantity: 3 }] }]
        })
      });
      assert.equal(d3.status, 201);
      const i3 = await req(`/v5-invoice-drafts/${d3.body.data.id}/issue`, actors.admin, {
        method: "POST",
        body: JSON.stringify({ idempotency_key: "issue-split-3b" })
      });
      assert.equal(i3.status, 201);

      // Duplicate replay with same idempotency key leaves totals untouched
      const i3Replay = await req(`/v5-invoice-drafts/${d3.body.data.id}/issue`, actors.admin, {
        method: "POST",
        body: JSON.stringify({ idempotency_key: "issue-split-3b" })
      });
      assert.equal(i3Replay.status, 200);

      // Overbilling attempt fails via existing V5 writer controls
      const overbillDraft = await req("/dispatch_cards/dc_fx_1/v5-invoice-drafts", actors.finance, {
        method: "POST",
        body: JSON.stringify({
          idempotency_key: "draft-overbill",
          lines: [{ quote_line_id: "ql_fx_10", sources: [{ source_type: "field_worksheet", source_id: "ws_fx_1", quantity: 1 }] }]
        })
      });
      assert.equal(overbillDraft.status, 409);

      const finalRes = await req("/finance/open-orders", actors.finance);
      assert.equal(finalRes.status, 200);
      const orderFinal = finalRes.body.data.orders[0];
      assert.equal(orderFinal.issued_net_amount, 1000);
      assert.equal(orderFinal.remaining_net_amount, 0);
      assert.equal(orderFinal.billing_status, "fully_billed");
      assert.equal(orderFinal.invoice_numbers.length, 3);
    });
  } finally {
    restoreV5Env(prev);
  }
});

test("Cases 3, 4 & 5: Supply missing/partial delivery, Service coverage/overlap blockers (unique Timesheet), and Legacy unallocated/draft/void/credit separation", () => {
  const db = {
    users: [
      { id: "u_sales", role: "Sales", name: "Demo Sales", is_active: true },
      { id: "u_tech", role: "Technician", name: "Demo Tech", is_active: true }
    ],
    clients: [
      { id: "cli_1", name: "Fictional Supply Client", is_active: true },
      { id: "cli_2", name: "Fictional Mixed Client", is_active: true }
    ],
    quotes: [
      // Case 3: 5-unit supply order (no customer delivery yet — only an inbound supplier GRN exists!)
      { id: "q_supply", quote_number: "QT-SUP-005", client_id: "cli_1", status: "Field_Dispatch", currency: "USD", pre_tax_total_cents: 30000, total_amount: 300, sales_owner_id: "u_sales", created_at: "2026-12-01T10:00:00Z" },
      // Case 4: Service order with 1 approved Timesheet missing register coverage + unresolved register overlap
      { id: "q_srv_block", quote_number: "QT-SRV-BLK", client_id: "cli_2", status: "Field_Dispatch", currency: "USD", pre_tax_total_cents: 80000, total_amount: 800, sales_owner_id: "u_sales", created_at: "2026-12-02T10:00:00Z" },
      // Case 5: Multi-line mixed order with legacy unallocated invoice + open draft + voided invoice + credit note
      { id: "q_mixed", quote_number: "QT-MIX-009", client_id: "cli_2", status: "Field_Dispatch", currency: "USD", pre_tax_total_cents: 100000, total_amount: 1000, sales_owner_id: "u_sales", created_at: "2026-12-03T10:00:00Z" }
    ],
    quote_lines: [
      { id: "ql_sup_1", quotation_id: "q_supply", description: "Training item kit", pricing_basis: "material", unit_of_measure: "each", quantity: 5, unit_price: 60, unit_price_cents: 6000, line_total_cents: 30000 },
      { id: "ql_srv_1", quotation_id: "q_srv_block", description: "Field maintenance", pricing_basis: "hourly", unit_of_measure: "h", quantity: 8, unit_price: 100, unit_price_cents: 10000, line_total_cents: 80000 },
      { id: "ql_mix_1", quotation_id: "q_mixed", description: "Valve overhaul", pricing_basis: "hourly", unit_of_measure: "h", quantity: 6, unit_price: 100, unit_price_cents: 10000, line_total_cents: 60000 },
      { id: "ql_mix_2", quotation_id: "q_mixed", description: "Seal kit", pricing_basis: "material", unit_of_measure: "each", quantity: 4, unit_price: 100, unit_price_cents: 10000, line_total_cents: 40000 }
    ],
    purchase_orders: [
      { id: "po_sup", quotation_id: "q_supply", po_reference: "PO-SUP-5", po_amount: 300, status: "verified", date_received: "2026-12-01" },
      { id: "po_srv", quotation_id: "q_srv_block", po_reference: "PO-SRV-8", po_amount: 800, status: "verified", date_received: "2026-12-02" },
      { id: "po_mix", quotation_id: "q_mixed", po_reference: "PO-MIX-9", po_amount: 1000, status: "verified", date_received: "2026-12-03" }
    ],
    dispatch_cards: [
      { id: "dc_sup", dispatch_number: "JOB-SUP-5", quotation_id: "q_supply", purchase_order_id: "po_sup" },
      { id: "dc_srv", dispatch_number: "JOB-SRV-8", quotation_id: "q_srv_block", purchase_order_id: "po_srv" },
      { id: "dc_mix", dispatch_number: "JOB-MIX-9", quotation_id: "q_mixed", purchase_order_id: "po_mix" }
    ],
    // Inbound supplier GRN must NOT satisfy customer delivery!
    goods_received_notes: [{ id: "grn_1", supplier_name: "Supplier", delivery_note_ref: "SUP-GRN-1", items: [{ received_quantity: 5 }] }],
    delivery_notes: [],
    field_worksheets: [
      { id: "ws_covered", dispatch_card_id: "dc_srv", technician_id: "u_tech", work_date: "2026-12-02", hours: 4, status: "Supervisor_Approved", timesheet_version: 2 },
      { id: "ws_uncovered", dispatch_card_id: "dc_srv", technician_id: "u_tech", work_date: "2026-12-03", hours: 4, status: "Supervisor_Approved", timesheet_version: 2 }
    ],
    worksheet_registers: [
      {
        id: "reg_overlap",
        reference: "WKS-OVL-1",
        status: "Approved",
        scope: { client_id: "cli_2", quote_id: "q_srv_block", purchase_order_id: "po_srv", project_title: "Overlap Case" },
        roster: [{ key: "r1", technician_id: "u_tech", display_name: "Demo Tech" }],
        lines: [{ roster_key: "r1", date: "2026-12-02", worksheet_id: "ws_covered", normal: 4, ot_15: 0, ot_20: 0 }],
        exceptions: [{ code: "OVERLAPPING_JOBS", severity: "high", key: "r1:2026-12-02", acknowledged_at: null }]
      }
    ],
    invoices: [
      // Historical legacy invoice without quote_line_id on multi-line q_mixed
      { id: "inv_hist", invoice_number: "INV-HIST-1", dispatch_card_id: "dc_mix", purchase_order_id: "po_mix", total_amount: 400, status: "sent", created_at: "2026-12-04T09:00:00Z" },
      // Voided legacy invoice (must be excluded from issued totals)
      { id: "inv_void", invoice_number: "INV-VOID-9", dispatch_card_id: "dc_mix", purchase_order_id: "po_mix", total_amount: 250, status: "voided", created_at: "2026-12-04T09:30:00Z" },
      // Orphaned historical invoice with missing quote/PO/dispatch links
      { id: "inv_orphan", invoice_number: "INV-ORPHAN-99", total_amount: 125, status: "sent", created_at: "2026-12-01T09:00:00Z" }
    ],
    invoice_lines: [
      // Legacy invoice line lacks quote_line_id
      { id: "il_hist_1", invoice_id: "inv_hist", description: "Historical mixed billing", quantity: 1, line_total: 400 }
    ],
    invoice_credit_notes: [
      // Credit note of USD 100 against INV-HIST-1 must stay separate and NOT restore order headroom to USD 700
      { id: "cn_1", invoice_id: "inv_hist", amount: 100, currency: "USD", reason: "Rate adjustment", status: "issued", issued_at: "2026-12-04T12:00:00Z" }
    ],
    legacy_invoice_drafts: [
      // Open prepared draft must be excluded from issued totals
      { id: "lidraft_open", dispatch_card_id: "dc_mix", quotation_id: "q_mixed", purchase_order_id: "po_mix", status: "prepared", candidate: { total: 200 }, prepared_by: "u_sales", prepared_at: "2026-12-04T14:00:00Z" }
    ]
  };

  const res1 = buildFinanceOpenOrders(db);

  // Supply order Case 3 (0 delivered -> missing_delivery_evidence)
  const supOrder = res1.orders.find((o) => o.quote_number === "QT-SUP-005");
  assert.equal(supOrder.evidence_status, "missing_delivery_evidence");
  assert.equal(supOrder.is_open, true);
  assert.ok(supOrder.exceptions.some((e) => e.code === "DELIVERY_EVIDENCE_MISSING"));
  assert.equal(supOrder.lines[0].evidence.delivered_quantity, 0);
  assert.equal(supOrder.lines[0].evidence.ordered_quantity, 5);

  // Unverified delivery note must NOT clear blocker or count as delivered_quantity
  db.delivery_notes.push({
    id: "dn_unverified",
    delivery_number: "DN-UNV-010",
    dispatch_card_id: "dc_sup",
    status: "dispatched",
    lines: [{ quote_line_id: "ql_sup_1", delivered_quantity: 2 }]
  });
  const resUnverifiedSup = buildFinanceOpenOrders(db);
  const supUnverified = resUnverifiedSup.orders.find((o) => o.quote_number === "QT-SUP-005");
  assert.equal(supUnverified.evidence_status, "missing_delivery_evidence");
  assert.equal(supUnverified.lines[0].evidence.delivered_quantity, 0);
  assert.equal(supUnverified.lines[0].evidence.unverified_delivery_refs.length, 1);

  // Now record verified, line-linked partial delivery (2 of 5 delivered) -> shows 2 of 5 delivered (3 outstanding)
  db.delivery_notes.push({
    id: "dn_1",
    delivery_number: "DN-DEMO-011",
    dispatch_card_id: "dc_sup",
    status: "verified",
    verified: true,
    proof_of_delivery_ref: "POD-DEMO-011",
    receiver_name: "Site Storekeeper Demo",
    verified_at: "2026-12-03T10:00:00Z",
    lines: [{ quote_line_id: "ql_sup_1", delivered_quantity: 2 }]
  });
  const resPartialSup = buildFinanceOpenOrders(db);
  const supPartial = resPartialSup.orders.find((o) => o.quote_number === "QT-SUP-005");
  assert.equal(supPartial.evidence_status, "partial_evidence");
  assert.equal(supPartial.lines[0].evidence.delivered_quantity, 2);
  assert.equal(supPartial.lines[0].evidence.outstanding_delivery_quantity, 3);
  assert.ok(!supPartial.exceptions.some((e) => e.code === "DELIVERY_EVIDENCE_MISSING"));

  // Service order Case 4: unique hours counted once (4+4=8h), missing coverage + overlap surfaced
  const srvOrder = res1.orders.find((o) => o.quote_number === "QT-SRV-BLK");
  assert.equal(srvOrder.evidence_summary.approved_worksheet_count, 2);
  assert.equal(srvOrder.evidence_summary.approved_hours, 8);
  assert.equal(srvOrder.evidence_status, "overlap_blocked");
  assert.ok(srvOrder.exceptions.some((e) => e.code === "REGISTER_COVERAGE_MISSING"));
  assert.ok(srvOrder.exceptions.some((e) => e.code === "OVERLAPPING_JOBS"));

  // Mixed order Case 5: legacy unallocated, draft excluded, void excluded, credit separate
  const mixOrder = res1.orders.find((o) => o.quote_number === "QT-MIX-009");
  assert.equal(mixOrder.approved_net_amount, 1000);
  assert.equal(mixOrder.issued_net_amount, 400); // draft 200 and void 250 excluded!
  assert.equal(mixOrder.credited_amount, 100);
  assert.equal(mixOrder.remaining_net_amount, 600); // credit does NOT restore headroom to 700!
  assert.equal(mixOrder.outstanding_amount, 300);
  assert.equal(mixOrder.open_drafts.length, 1);
  assert.equal(mixOrder.voided_invoices.length, 1);
  assert.equal(mixOrder.reconciliation_required, true);
  assert.equal(mixOrder.invoices[0].line_attribution_status, "unallocated");
  assert.equal(mixOrder.lines[0].issued_net_amount, null, "Never guess multi-line allocation");
  assert.equal(mixOrder.lines[0].line_status, "reconciliation_required");
  assert.ok(mixOrder.exceptions.some((e) => e.code === "CREDIT_NOTE_HEADROOM_LOCKED"));

  // Orphaned unattributed invoice surfaced
  assert.equal(res1.legacy_unattributed_invoices.length, 1);
  assert.equal(res1.legacy_unattributed_invoices[0].invoice_number, "INV-ORPHAN-99");
});

test("Case 6 (Permissions, Currency Separation, Filtering & CSV Export Parity across all 12 roles)", async () => {
  const allRoles = Object.values(roles);
  await withApi((db) => {
    db.users = allRoles.map((role, i) => ({
      id: `u_role_${i}`,
      role,
      name: `${role} User`,
      email: `role_${i}@fx.invalid`,
      is_active: true
    }));
    db.clients = [{ id: "c_usd", name: "=FORMULA_CLIENT", is_active: true }];
    db.quotes = [
      { id: "q_usd", quote_number: "Q-USD-1", client_id: "c_usd", status: "Field_Dispatch", currency: "USD", pre_tax_total_cents: 50000, total_amount: 500, department: "Engineering", created_at: "2026-12-02T10:00:00Z" },
      { id: "q_zwg", quote_number: "Q-ZWG-1", client_id: "c_usd", status: "Field_Dispatch", currency: "ZWG", pre_tax_total_cents: 120000, total_amount: 1200, department: "Supply", created_at: "2026-12-01T10:00:00Z" }
    ];
    db.quote_lines = [
      { id: "ql_u1", quotation_id: "q_usd", description: "USD Line", pricing_basis: "hourly", quantity: 5, unit_price_cents: 10000, line_total_cents: 50000 },
      { id: "ql_z1", quotation_id: "q_zwg", description: "ZWG Line", pricing_basis: "material", quantity: 10, unit_price_cents: 12000, line_total_cents: 120000 }
    ];
    db.purchase_orders = [
      { id: "po_u1", quotation_id: "q_usd", po_reference: "PO-USD", po_amount: 500, status: "verified" },
      { id: "po_z1", quotation_id: "q_zwg", po_reference: "PO-ZWG", po_amount: 1200, status: "verified" }
    ];
  }, async ({ req }) => {
    // 1. Check all 12 roles permission matrix
    for (const [i, role] of allRoles.entries()) {
      const actor = { id: `u_role_${i}`, role };
      const jsonRes = await req("/finance/open-orders", actor);
      const csvRes = await req("/exports/pastel-review/open-orders.csv", actor);
      if (role === roles.ADMIN || role === roles.FINANCE) {
        assert.equal(jsonRes.status, 200, `${role} allowed JSON`);
        assert.equal(csvRes.status, 200, `${role} allowed CSV`);
      } else {
        assert.equal(jsonRes.status, 403, `${role} refused JSON`);
        assert.equal(csvRes.status, 403, `${role} refused CSV`);
        assert.equal(jsonRes.body.data, undefined, `${role} leaks no data`);
      }
    }

    // 2. Check separate currency buckets
    const finActor = { id: `u_role_${allRoles.indexOf(roles.FINANCE)}`, role: roles.FINANCE };
    const full = await req("/finance/open-orders", finActor);
    assert.equal(full.body.data.totals_by_currency.USD.approved_net_amount, 500);
    assert.equal(full.body.data.totals_by_currency.ZWG.approved_net_amount, 1200);

    // 3. Filtered query matches exported CSV row count, neutralises formulas, and matches totals
    const filteredJson = await req("/finance/open-orders?department=Engineering", finActor);
    assert.equal(filteredJson.body.data.orders.length, 1);
    const filteredCsv = await req("/exports/pastel-review/open-orders.csv?department=Engineering", finActor);
    assert.equal(filteredCsv.status, 200);
    assert.match(filteredCsv.headers.get("content-disposition"), /orac-review-open-orders-/);
    const lines = filteredCsv.body.trim().split("\n");
    assert.equal(lines.length, 2); // header + 1 row
    assert.ok(lines[1].includes("'=FORMULA_CLIENT"), "Formula injection neutralised");
    assert.ok(lines[1].includes("Q-USD-1"));
    assert.ok(!lines[1].includes("Q-ZWG-1"));
  });
});

test("exportFinanceOpenOrdersCsv matches filtered summary directly", () => {
  const out = exportFinanceOpenOrdersCsv({
    quotes: [{ id: "q1", quote_number: "Q-1", status: "PO_Verified", pre_tax_total_cents: 25000, currency: "USD" }],
    quote_lines: [{ id: "ql1", quotation_id: "q1", description: "Service", pricing_basis: "hourly", quantity: 2.5, unit_price_cents: 10000, line_total_cents: 25000 }],
    purchase_orders: [{ id: "po1", quotation_id: "q1", po_reference: "PO-1", po_amount: 250, status: "verified" }]
  });
  assert.equal(out.row_count, 1);
  assert.equal(out.totals_by_currency.USD.approved_net_amount, 250);
  assert.match(out.csv, /^order_id,quote_number,/);
});

test("Service pricing_basis wins over store.js legacy cost_type=material backfill, and Draft/Void invoice rows stay excluded", () => {
  const result = buildFinanceOpenOrders({
    clients: [{ id: "c1", name: "Client" }],
    quotes: [{ id: "q1", quote_number: "Q-SVC-1", client_id: "c1", status: "Field_Dispatch", currency: "USD", pre_tax_total_cents: 80000 }],
    quote_lines: [{
      id: "ql1", quotation_id: "q1", description: "Hourly repair", pricing_basis: "hourly",
      cost_type: "material", item_type: "standard", quantity: 8, unit_price_cents: 10000, line_total_cents: 80000
    }],
    purchase_orders: [{ id: "po1", quotation_id: "q1", po_reference: "PO-SVC-1", po_amount: 800, status: "verified" }],
    dispatch_cards: [{ id: "dc1", dispatch_number: "JOB-SVC-1", quotation_id: "q1", purchase_order_id: "po1" }],
    field_worksheets: [{ id: "ws1", dispatch_card_id: "dc1", technician_id: "t1", work_date: "2026-12-02", hours: 8, status: "Supervisor_Approved", timesheet_version: 2 }],
    worksheet_registers: [{
      id: "r1", reference: "WKS-1", status: "Approved",
      scope: { client_id: "c1", quote_id: "q1", purchase_order_id: "po1" },
      roster: [{ key: "k1", technician_id: "t1" }],
      lines: [{ roster_key: "k1", date: "2026-12-02", worksheet_id: "ws1", normal: 8 }],
      exceptions: [{ code: "OVERLAPPING_JOBS", severity: "high", key: "k1:2026-12-02", acknowledged_at: null }]
    }],
    invoices: [
      { id: "inv_draft", invoice_number: "INV-D", quotation_id: "q1", total_amount: 200, status: "Draft" },
      { id: "inv_void", invoice_number: "INV-V", quotation_id: "q1", total_amount: 250, status: "Void" },
      { id: "inv_real", invoice_number: "INV-R", quotation_id: "q1", total_amount: 300, status: "Sent" }
    ]
  });
  const o = result.orders[0];
  assert.equal(o.order_type, "service");
  assert.equal(o.evidence_status, "overlap_blocked");
  assert.equal(o.issued_net_amount, 300);
  assert.equal(o.remaining_net_amount, 500);
  assert.equal(o.open_drafts.length, 1);
  assert.equal(o.voided_invoices.length, 1);
});

test("Internal stock issue only (SIV & material_usage): tracks internal fulfillment and keeps actionable customer-delivery blocker", () => {
  const result = buildFinanceOpenOrders({
    clients: [{ id: "c_siv", name: "Internal SIV Client" }],
    catalog_items: [{ id: "cat_valve", name: "Control Valve 50mm" }],
    stock_items: [{ id: "stk_valve", catalog_item_id: "cat_valve", name: "Control Valve 50mm" }],
    quotes: [{ id: "q_siv", quote_number: "QT-SIV-ONLY", client_id: "c_siv", status: "Field_Dispatch", currency: "USD", pre_tax_total_cents: 50000 }],
    quote_lines: [{
      id: "ql_siv_1", quotation_id: "q_siv", catalog_item_id: "cat_valve", description: "Control Valve 50mm",
      pricing_basis: "material", unit_of_measure: "each", quantity: 5, unit_price_cents: 10000, line_total_cents: 50000
    }],
    purchase_orders: [{ id: "po_siv", quotation_id: "q_siv", po_reference: "PO-SIV-1", po_amount: 500, status: "verified" }],
    dispatch_cards: [{ id: "dc_siv", dispatch_number: "JOB-SIV-1", quotation_id: "q_siv", purchase_order_id: "po_siv" }],
    store_issue_vouchers: [{
      id: "siv_1",
      siv_number: "SIV-001",
      dispatch_card_id: "dc_siv",
      status: "Issued",
      items: [{ stock_item_id: "stk_valve", quantity_issued: 3 }]
    }],
    material_usage: [{
      id: "mu_1",
      dispatch_card_id: "dc_siv",
      quote_line_id: "ql_siv_1",
      description: "Field install 2 units",
      quantity_used: 2
    }]
  });

  const o = result.orders[0];
  assert.equal(o.evidence_summary.supply_internal_fulfilled_quantity, 5);
  assert.equal(o.evidence_summary.supply_delivered_quantity, 0);
  assert.equal(o.lines[0].evidence.internal_fulfilled_quantity, 5);
  assert.equal(o.lines[0].evidence.internal_fulfillment_status, "internally_issued");
  assert.equal(o.lines[0].evidence.delivered_quantity, 0);
  assert.equal(o.lines[0].evidence.delivery_status, "missing_delivery_evidence");
  assert.equal(o.evidence_status, "missing_delivery_evidence");
  assert.ok(o.exceptions.some((e) => e.code === "DELIVERY_EVIDENCE_MISSING" && e.blocking === true));
  const deliveryBlocker = o.exceptions.find((e) => e.code === "DELIVERY_EVIDENCE_MISSING");
  assert.match(deliveryBlocker.message, /Record a delivery note/);
  assert.match(deliveryBlocker.message, /receiver to confirm it before invoicing/);
  assert.deepEqual(o.missing_workflows, []);
  assert.equal(result.summary.missing_wave2_workflow_orders, 0);
  assert.equal(result.wave2_workflow_gaps.length, 0);
});

test("Unmatched item on a single-line order: never guessed onto the quote line and surfaces unmatched records", () => {
  const result = buildFinanceOpenOrders({
    clients: [{ id: "c_single", name: "Single Line Client" }],
    stock_items: [{ id: "stk_other", catalog_item_id: "cat_other_99", name: "Unrelated Bolt" }],
    quotes: [{ id: "q_single", quote_number: "QT-SINGLE-01", client_id: "c_single", status: "Field_Dispatch", currency: "USD", pre_tax_total_cents: 40000 }],
    quote_lines: [{
      id: "ql_single_1", quotation_id: "q_single", catalog_item_id: "cat_pump_1", description: "Slurry Pump Seal",
      pricing_basis: "material", unit_of_measure: "each", quantity: 4, unit_price_cents: 10000, line_total_cents: 40000
    }],
    purchase_orders: [{ id: "po_single", quotation_id: "q_single", po_reference: "PO-SINGLE-01", po_amount: 400, status: "verified" }],
    dispatch_cards: [{ id: "dc_single", dispatch_number: "JOB-SINGLE-01", quotation_id: "q_single", purchase_order_id: "po_single" }],
    store_issue_vouchers: [{
      id: "siv_unmatched",
      siv_number: "SIV-OTHER-99",
      dispatch_card_id: "dc_single",
      items: [{ stock_item_id: "stk_other", quantity_issued: 4 }]
    }],
    material_usage: [{
      id: "mu_unlinked",
      dispatch_card_id: "dc_single",
      description: "Ad-hoc consumable without quote_line_id or matching catalog_item_id",
      quantity_used: 2
    }],
    delivery_notes: [{
      id: "dn_unlinked",
      delivery_number: "DN-NO-LINE",
      dispatch_card_id: "dc_single",
      status: "verified",
      verified: true,
      proof_of_delivery_ref: "POD-NO-LINE",
      verified_at: "2026-12-04T10:00:00Z",
      lines: [{ description: "Unlinked item on single-line order", delivered_quantity: 4 }]
    }]
  });

  const o = result.orders[0];
  assert.equal(o.lines[0].evidence.internal_fulfilled_quantity, 0, "Unmatched items must NOT attach to the single quote line");
  assert.equal(o.lines[0].evidence.delivered_quantity, 0, "Delivery note missing quote_line_id must NOT attach to the single quote line");
  assert.equal(o.unmatched_internal_items.length, 2);
  assert.equal(o.unmatched_delivery_items.length, 1);
  assert.equal(o.evidence_status, "missing_delivery_evidence");
  assert.ok(o.exceptions.some((e) => e.code === "UNLINKED_FULFILLMENT_EVIDENCE"));
  assert.ok(o.exceptions.some((e) => e.code === "DELIVERY_EVIDENCE_MISSING" && e.blocking === true));
  assert.deepEqual(o.missing_workflows, []);
  assert.equal(result.summary.missing_wave2_workflow_orders, 0);
  assert.equal(result.wave2_workflow_gaps.length, 0);
});

test("Verified partial customer delivery clears DELIVERY_EVIDENCE_MISSING and tracks partial outstanding balance", () => {
  const fixture = {
    clients: [{ id: "c_pod", name: "POD Client" }],
    quotes: [{ id: "q_pod", quote_number: "QT-POD-05", client_id: "c_pod", status: "Field_Dispatch", currency: "USD", pre_tax_total_cents: 50000 }],
    quote_lines: [{
      id: "ql_pod_1", quotation_id: "q_pod", catalog_item_id: "cat_sensor", description: "Vibration Sensor",
      pricing_basis: "material", unit_of_measure: "each", quantity: 5, unit_price_cents: 10000, line_total_cents: 50000
    }],
    purchase_orders: [{ id: "po_pod", quotation_id: "q_pod", po_reference: "PO-POD-05", po_amount: 500, status: "verified" }],
    dispatch_cards: [{ id: "dc_pod", dispatch_number: "JOB-POD-05", quotation_id: "q_pod", purchase_order_id: "po_pod" }],
    store_issue_vouchers: [{
      id: "siv_pod",
      siv_number: "SIV-POD-05",
      dispatch_card_id: "dc_pod",
      items: [{ quote_line_id: "ql_pod_1", quantity_issued: 5 }]
    }],
    delivery_notes: [
      {
        id: "dn_verified_part",
        delivery_number: "DN-POD-1",
        dispatch_card_id: "dc_pod",
        status: "verified",
        verified: true,
        proof_of_delivery_ref: "POD-SIGNED-001",
        receiver_name: "Mwansa Storekeeper",
        verified_at: "2026-12-04T11:30:00Z",
        lines: [{ quote_line_id: "ql_pod_1", delivered_quantity: 3 }]
      },
      {
        id: "dn_draft_ignored",
        delivery_number: "DN-DRAFT-2",
        dispatch_card_id: "dc_pod",
        status: "pending",
        lines: [{ quote_line_id: "ql_pod_1", delivered_quantity: 2 }]
      }
    ]
  };
  const result = buildFinanceOpenOrders(fixture);

  const o = result.orders[0];
  assert.equal(o.evidence_summary.supply_internal_fulfilled_quantity, 5);
  assert.equal(o.evidence_summary.supply_delivered_quantity, 3);
  assert.equal(o.lines[0].evidence.delivered_quantity, 3);
  assert.equal(o.lines[0].evidence.outstanding_delivery_quantity, 2);
  assert.equal(o.lines[0].evidence.delivery_status, "partial_delivery");
  assert.equal(o.lines[0].evidence.unverified_delivery_refs.length, 1);
  assert.equal(o.evidence_status, "partial_evidence");
  assert.ok(!o.exceptions.some((e) => e.code === "DELIVERY_EVIDENCE_MISSING"), "Verified partial delivery clears missing delivery blocker");
  assert.ok(o.exceptions.some((e) => e.code === "PARTIAL_DELIVERY_EVIDENCE" && e.blocking === false));
  assert.equal(o.missing_workflows.length, 0);

  fixture.invoices = [{
    id: "inv_pod", quotation_id: "q_pod", dispatch_card_id: "dc_pod",
    invoice_number: "INV-POD-1", status: "Issued", total_amount: 300
  }];
  fixture.invoice_lines = [{
    id: "il_pod", invoice_id: "inv_pod", quote_line_id: "ql_pod_1",
    quantity: 3, unit_price: 100, line_total: 300
  }];
  const balance = buildFinanceOpenOrders(fixture).orders[0];
  assert.equal(balance.billing_status, "partially_billed");
  assert.equal(balance.lines[0].issued_quantity, 3);
  assert.equal(balance.remaining_net_amount, 200);
  assert.equal(balance.next_action, "Review outstanding evidence before invoicing");
  assert.match(exportFinanceOpenOrdersCsv(fixture).csv, /PARTIAL_DELIVERY_EVIDENCE/);
});
