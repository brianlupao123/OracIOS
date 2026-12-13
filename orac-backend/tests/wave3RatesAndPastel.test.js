import test from "node:test";
import assert from "node:assert/strict";
import { normalizeDb, SCHEMA_COLLECTIONS } from "../src/store.js";
import { roles } from "../src/permissions.js";
import {
  listRateBooks,
  resolveCommercialRate,
  getCommercialPolicyVerification,
  createRateBook,
  reviewRateBook,
  publishRateBook
} from "../src/controllers/rateBooksController.js";
import {
  getPastelBatches,
  updatePastelMappings,
  createPastelBatch,
  downloadPastelBatchCsv,
  reconcilePastelBatch
} from "../src/controllers/pastelBatchesController.js";
import { exportInvoicesCsv } from "../src/exporter.js";
import { createPastelExportBatch, updatePastelMappingConfig, listPastelBatchesOverview, reconcilePastelExportBatch } from "../src/pastelBatchExport.js";
import { readFileSync } from "node:fs";
import { buildFixtureRecords } from "../scripts/pilot-fixture/build-fixture-records.mjs";
import { buildV5InvoiceCandidate } from "../src/v5InvoiceWriter.js";
import { computeLabourCost } from "../src/payroll.js";
import { EXCEPTION_CODES } from "../src/worksheetRegisterLogic.js";

function makeStore() {
  let seq = 0;
  return {
    id(prefix) { return `${prefix}_w3_${++seq}`; },
    audit(db, actor, entityType, entityId, action, before, after) {
      db.audit_logs.push({
        id: `audit_w3_${++seq}`,
        actor_id: actor?.id || null,
        entity_type: entityType,
        entity_id: entityId,
        action,
        old_values: before,
        new_values: after,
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
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
    header(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    send(data) { this.body = data; return this; }
  };
}

function call(fn, db, store, userId, { body = {}, params = {}, query = {} } = {}) {
  const res = makeRes();
  fn({ db, store, user: { id: userId }, body, params, query }, res);
  return res;
}

function seedFixtureDb() {
  const db = normalizeDb({}, { seedDemoRecords: false });
  const allRoles = Object.values(roles);
  db.users = allRoles.map((role, idx) => ({
    id: `u_${idx}`,
    role,
    full_name: `${role} User`,
    email: `${role.toLowerCase().replace(/[^a-z0-9]/g, "")}@orac.test`,
    is_active: true,
    ...(role === roles.CLIENT_VIEWER ? { client_id: "c_apex" } : {})
  }));
  db.users.push({ id: "u_fin_2", role: roles.FINANCE, full_name: "Second Finance", email: "fin2@orac.test", is_active: true });

  db.clients.push(
    { id: "c_apex", name: "Apex Platinum Fictional" },
    { id: "c_zimplats", name: "Zimplats Test Client", pastel_account_code: "ZIMP01" }
  );

  db.quotes.push({
    id: "q_hist",
    quote_number: "Q-0001",
    client_id: "c_apex",
    status: "Invoiced",
    currency: "USD",
    tax_status: "unconfigured",
    total_amount: 500
  });
  db.quote_lines.push({
    id: "ql_hist_1",
    quotation_id: "q_hist",
    description: "Fitter field labour",
    quantity: 20,
    unit_price: 25,
    line_total: 500,
    unit_price_cents: 2500,
    line_total_cents: 50000
  });
  db.purchase_orders.push({
    id: "po_1",
    quotation_id: "q_hist",
    po_reference: "PO-APEX-2026-01",
    po_amount: 500,
    status: "verified"
  });
  db.dispatch_cards.push({
    id: "d_1",
    dispatch_number: "JOB-0001",
    quotation_id: "q_hist",
    purchase_order_id: "po_1"
  });
  db.timesheets.push({
    id: "ts_1",
    dispatch_card_id: "d_1",
    user_id: "u_4",
    hours_logged: 20,
    hourly_rate: 20
  });
  db.invoices.push({
    id: "inv_hist_1",
    invoice_number: "INV-2026-001",
    dispatch_card_id: "d_1",
    purchase_order_id: "po_1",
    status: "issued",
    total_amount: 500,
    generated_at: "2026-11-15T10:00:00Z"
  });
  db.invoice_lines.push(
    {
      id: "il_1",
      invoice_id: "inv_hist_1",
      description: "Field service labour",
      quantity: 20,
      unit_price: 20,
      line_total: 400,
      gl_account_code: "SALES-SERVICE",
      cost_center: "FIELD"
    },
    {
      id: "il_2",
      invoice_id: "inv_hist_1",
      description: "Wear liner plates",
      quantity: 2,
      unit_price: 50,
      line_total: 100,
      gl_account_code: "SALES-MATERIALS",
      cost_center: "FIELD"
    }
  );
  return db;
}

const findUser = (db, role) => db.users.find((u) => u.role === role);

test("SCHEMA_COLLECTIONS registers versioned rate_book_versions alongside pastel collections", () => {
  assert.ok(SCHEMA_COLLECTIONS.includes("rate_book_versions"));
  assert.ok(SCHEMA_COLLECTIONS.includes("pastel_export_batches"));
  assert.ok(SCHEMA_COLLECTIONS.includes("pastel_export_lines"));
});

test("Rate Books: separated models, maker-checker review/publish, no overtime client inflation, zero historical mutation", () => {
  const db = seedFixtureDb();
  const store = makeStore();
  const admin = findUser(db, roles.ADMIN);
  const fin1 = findUser(db, roles.FINANCE);
  const fin2 = db.users.find((u) => u.id === "u_fin_2");
  const sales = findUser(db, roles.SALES);

  // Commercial selling rate books refuse payroll overtime multipliers
  const inflatedCommercial = call(createRateBook, db, store, fin1.id, {
    body: {
      book_code: "COMM-STD",
      book_kind: "commercial_selling",
      title: "Bad OT Multiplier",
      scope: "default",
      effective_from: "2026-11-01",
      entries: [{ item_key: "Fitter", description: "Fitter hr", unit_rate: 14, ot_15_multiplier: 1.5 }]
    }
  });
  assert.equal(inflatedCommercial.statusCode, 409);
  assert.equal(inflatedCommercial.body.code, "COMMERCIAL_OVERTIME_MULTIPLIER_FORBIDDEN");

  // Create default commercial book v1
  const v1Create = call(createRateBook, db, store, fin1.id, {
    body: {
      book_code: "COMM-STD",
      book_kind: "commercial_selling",
      title: "Standard Commercial 2026",
      scope: "default",
      effective_from: "2026-11-01",
      entries: [{ item_key: "Fitter", description: "Fitter field labour", pricing_basis: "hourly", unit_of_measure: "hours", unit_rate: 14.5 }]
    }
  });
  assert.equal(v1Create.statusCode, 201);
  assert.equal(v1Create.body.data.status, "draft");
  assert.equal(v1Create.body.data.version_number, 1);

  // Creator cannot self-review or publish unreviewed
  const selfReview = call(reviewRateBook, db, store, fin1.id, { params: { id: v1Create.body.data.id } });
  assert.equal(selfReview.statusCode, 403);
  assert.equal(selfReview.body.code, "RATE_BOOK_MAKER_CHECKER_REQUIRED");

  const unreviewedPub = call(publishRateBook, db, store, admin.id, { params: { id: v1Create.body.data.id } });
  assert.equal(unreviewedPub.statusCode, 409);
  assert.equal(unreviewedPub.body.code, "RATE_BOOK_PUBLISH_REQUIRES_REVIEW");

  // Independent Finance user reviews, then Admin publishes
  const reviewed = call(reviewRateBook, db, store, fin2.id, { params: { id: v1Create.body.data.id } });
  assert.equal(reviewed.statusCode, 200);
  assert.equal(reviewed.body.data.status, "reviewed");

  const published1 = call(publishRateBook, db, store, admin.id, { params: { id: v1Create.body.data.id } });
  assert.equal(published1.statusCode, 200);
  assert.equal(published1.body.data.status, "published");

  // Create & publish v2 at a higher rate ($32.00) -> must supersede v1 and NEVER mutate existing inv_hist_1 ($500) or ql_hist_1 ($25)
  const v2Create = call(createRateBook, db, store, fin1.id, {
    body: {
      book_code: "COMM-STD",
      book_kind: "commercial_selling",
      title: "Standard Commercial Q4 Update",
      scope: "default",
      effective_from: "2026-12-01",
      entries: [{ item_key: "Fitter", description: "Fitter field labour", pricing_basis: "hourly", unit_of_measure: "hours", unit_rate: 32.0 }]
    }
  });
  assert.equal(v2Create.body.data.version_number, 2);
  call(reviewRateBook, db, store, admin.id, { params: { id: v2Create.body.data.id } });
  const published2 = call(publishRateBook, db, store, fin2.id, { params: { id: v2Create.body.data.id } });
  assert.equal(published2.statusCode, 200);
  assert.equal(published2.body.data.supersedes_version_id, v1Create.body.data.id);
  assert.equal(db.rate_book_versions.find((r) => r.id === v1Create.body.data.id).status, "superseded");

  // Historical issued invoice & quote snapshots remain completely unchanged
  assert.equal(db.invoices[0].total_amount, 500);
  assert.equal(db.quote_lines[0].unit_price, 25);
  assert.equal(db.quote_lines[0].unit_price_cents, 2500);

  // Client-specific rate book overrides default on resolution
  const clientDraft = call(createRateBook, db, store, fin1.id, {
    body: {
      book_code: "COMM-APEX",
      book_kind: "commercial_selling",
      title: "Apex Contract Schedule",
      scope: "client",
      client_id: "c_apex",
      effective_from: "2026-12-01",
      entries: [{ item_key: "Fitter", description: "Apex Contract Fitter", pricing_basis: "hourly", unit_rate: 19.5 }]
    }
  });
  call(reviewRateBook, db, store, fin2.id, { params: { id: clientDraft.body.data.id } });
  call(publishRateBook, db, store, admin.id, { params: { id: clientDraft.body.data.id } });

  const resolvedApex = call(resolveCommercialRate, db, store, sales.id, {
    query: { book_kind: "commercial_selling", client_id: "c_apex", item_key: "Fitter", as_of_date: "2026-12-05" }
  });
  assert.equal(resolvedApex.statusCode, 200);
  assert.equal(resolvedApex.body.data.entry.unit_rate, 19.5);
  assert.equal(resolvedApex.body.data.scope, "client");

  // Internal cost & payroll wage books remain invisible/forbidden to Sales & Client Viewer across all 12 roles
  const costDraft = call(createRateBook, db, store, fin1.id, {
    body: {
      book_code: "COST-INT",
      book_kind: "internal_cost",
      title: "Internal Cost Benchmark",
      scope: "default",
      effective_from: "2026-11-01",
      entries: [{ item_key: "Fitter", description: "Fitter loaded cost", unit_rate: 9.0, ot_15_multiplier: 1.5, ot_20_multiplier: 2.0 }]
    }
  });
  assert.equal(costDraft.statusCode, 201);

  const salesList = call(listRateBooks, db, store, sales.id);
  assert.equal(salesList.statusCode, 200);
  assert.ok(salesList.body.data.every((item) => item.book_kind === "commercial_selling" && item.status === "published"));
  const salesInternalAsk = call(listRateBooks, db, store, sales.id, { query: { book_kind: "internal_cost" } });
  assert.equal(salesInternalAsk.statusCode, 403);

  for (const user of db.users) {
    if (![roles.ADMIN, roles.FINANCE, roles.MANAGEMENT, roles.SALES].includes(user.role)) {
      const denied = call(listRateBooks, db, store, user.id);
      assert.equal(denied.statusCode, 403, `${user.role} must be refused from rate-books`);
    }
    if (![roles.ADMIN, roles.FINANCE].includes(user.role)) {
      assert.throws(() => call(createRateBook, db, store, user.id, { body: {} }), /cannot perform manageRateBooks/);
    }
  }
});

test("Policy confirmation: fixed/min-hours indivisibility, client overtime = 1.0x vs payroll OT, overlap constants", () => {
  const db = normalizeDb({}, { seedDemoRecords: false });
  const summaryRes = call(getCommercialPolicyVerification, db, makeStore(), (() => {
    db.users.push({ id: "u_f", role: roles.FINANCE, is_active: true });
    return "u_f";
  })());
  assert.equal(summaryRes.statusCode, 200);
  assert.match(summaryRes.body.data.confirmed_engine_invariants.fixed_and_minimum_hours, /Indivisible/);
  assert.equal(EXCEPTION_CODES.OVERLAPPING_JOBS, "OVERLAPPING_JOBS");
  assert.equal(EXCEPTION_CODES.BILLABLE_ENTRY_OVERLAP, "BILLABLE_ENTRY_OVERLAP");

  // Payroll uses overtime multipliers while commercial invoices do not
  const payrollCost = computeLabourCost({
    employees: [{ technician_id: "t1", full_name: "Test Tech", trade: "Fitter", normal_hours: 8, overtime_15_hours: 2, overtime_20_hours: 0 }]
  }, { Fitter: 10 });
  assert.equal(payrollCost.total_cost, 110); // 8*10 + 2*15

  // Verify fixed/min-hours line without completion is blocked in V5 candidate builder
  const prevWf = process.env.ORAC_V5_COMMERCIAL_WORKFLOW;
  const prevWr = process.env.ORAC_V5_INVOICE_WRITER;
  process.env.ORAC_V5_COMMERCIAL_WORKFLOW = "enabled";
  process.env.ORAC_V5_INVOICE_WRITER = "enabled";
  try {
    const blockedV5 = buildV5InvoiceCandidate(
      {
        ...normalizeDb({}, { seedDemoRecords: false }),
        quotes: [{ id: "q1", client_id: "c1", v5_commercial_workflow: true, currency: "USD", tax_status: "unconfigured", commercial_acceptance_status: "po_verified", commercial_acceptance_po_id: "po1" }],
        purchase_orders: [{ id: "po1", po_amount: 1000, status: "verified" }],
        dispatch_cards: [{ id: "d1", quotation_id: "q1", purchase_order_id: "po1" }],
        quote_lines: [{ id: "ql1", quotation_id: "q1", description: "Fixed Shutdown", pricing_basis: "fixed", quantity: 1, unit_price_cents: 50000, currency: "USD" }]
      },
      "d1",
      [{ quote_line_id: "ql1", sources: [] }],
      { storeDriver: "postgres" }
    );
    assert.equal(blockedV5.error.code, "V5_LINE_COMPLETION_REQUIRED");
  } finally {
    if (prevWf === undefined) delete process.env.ORAC_V5_COMMERCIAL_WORKFLOW; else process.env.ORAC_V5_COMMERCIAL_WORKFLOW = prevWf;
    if (prevWr === undefined) delete process.env.ORAC_V5_INVOICE_WRITER; else process.env.ORAC_V5_INVOICE_WRITER = prevWr;
  }
});

test("Acceptance Case 7 — Pastel Rehearsal: positional Header/Detail export, separate doc refs, tie-out, duplicate block & rehearsal gate", () => {
  const db = seedFixtureDb();
  const store = makeStore();
  const fin = findUser(db, roles.FINANCE);
  const tech = findUser(db, roles.TECHNICIAN);
  const clientViewer = findUser(db, roles.CLIENT_VIEWER);

  // Unprivileged roles refused on Pastel batch endpoints
  assert.throws(() => call(getPastelBatches, db, store, tech.id), /cannot perform exportPastel/);
  assert.throws(() => call(getPastelBatches, db, store, clientViewer.id), /cannot perform exportPastel/);

  // Existing parallel review CSV remains intact and separate
  const reviewCsv = exportInvoicesCsv(db);
  assert.match(reviewCsv, /^transaction_type,transaction_id/);
  assert.match(reviewCsv, /INV-2026-001/);

  // Staging production batch is refused BEFORE a test-company rehearsal is reconciled
  const blockedProd = call(createPastelBatch, db, store, fin.id, {
    body: { mode: "production_staged", invoice_ids: ["inv_hist_1"] }
  });
  assert.equal(blockedProd.statusCode, 409);
  assert.equal(blockedProd.body.code, "PASTEL_REHEARSAL_RECONCILIATION_REQUIRED");

  // Missing client Pastel customer code blocks rehearsal creation fail-closed
  const missingCode = call(createPastelBatch, db, store, fin.id, {
    body: { mode: "test_company_rehearsal", invoice_ids: ["inv_hist_1"], period: 11 }
  });
  assert.equal(missingCode.statusCode, 409);
  assert.equal(missingCode.body.code, "PASTEL_CUSTOMER_CODE_MISSING");

  const admin = findUser(db, roles.ADMIN);
  const companyMapping = call(updatePastelMappings, db, store, fin.id, {
    body: { customer_codes: { c_apex: "LIVE01" } }
  });
  assert.equal(companyMapping.statusCode, 200);
  const rehearsal = call(getPastelBatches, db, store, fin.id);
  assert.equal(rehearsal.body.data.eligible_invoices[0].customer_account_code, null);

  const financeSettings = call(updatePastelMappings, db, store, fin.id, {
    body: { mode: "test_company_rehearsal", home_currency: "ZAR" }
  });
  assert.equal(financeSettings.statusCode, 403);
  assert.equal(call(updatePastelMappings, db, store, fin.id, {
    body: { mode: "test_company_rehearsal", customer_terms: { c_apex: { basis: "invoice_date", days: 30 } } }
  }).statusCode, 403);
  const mapped = call(updatePastelMappings, db, store, admin.id, {
    body: {
      mode: "test_company_rehearsal",
      home_currency: "USD",
      customer_codes: { c_apex: "APEX01" },
      customer_terms: { c_apex: { basis: "invoice_date", days: 30 } },
      gl_accounts: { "SALES-SERVICE": "4010/000", "SALES-MATERIALS": "4100/000" },
      tax_codes: { unconfigured: "02" },
      tax_rates: { "02": 0 }
    }
  });
  assert.equal(mapped.statusCode, 200);
  assert.equal(mapped.body.data.customer_codes.c_apex, "APEX01");
  assert.equal(db.clients.find((client) => client.id === "c_apex").pastel_account_code, "LIVE01");
  const invalidRate = call(updatePastelMappings, db, store, admin.id, {
    body: { mode: "test_company_rehearsal", tax_rates: { "02": 0.15 } }
  });
  assert.equal(invalidRate.body.code, "PASTEL_ZERO_TAX_REQUIRED");
  const company = call(getPastelBatches, db, store, fin.id, { query: { mode: "production_staged" } });
  assert.equal(company.body.data.eligible_invoices[0].customer_account_code, "LIVE01");
  assert.equal(company.body.data.mapping.home_currency, "");
  assert.deepEqual(company.body.data.mapping.customer_terms, {});
  assert.equal(company.body.data.mapping.gl_accounts["SALES-SERVICE"], "");
  assert.equal(company.body.data.mapping.tax_codes.unconfigured, "");

  call(updatePastelMappings, db, store, admin.id, {
    body: {
      mode: "production_staged",
      home_currency: "USD",
      customer_terms: { c_apex: { basis: "invoice_date", days: 0 } },
      gl_accounts: { "SALES-SERVICE": "4000/000", "SALES-MATERIALS": "4100/000" },
      tax_codes: { unconfigured: "00" },
      tax_rates: { "00": 0 }
    }
  });

  // Export rehearsal batch -> posted MUST remain false & pastel_document_number MUST remain null
  const missingPeriod = call(createPastelBatch, db, store, fin.id, {
    body: { mode: "test_company_rehearsal", invoice_ids: ["inv_hist_1"] }
  });
  assert.equal(missingPeriod.statusCode, 400);
  assert.equal(missingPeriod.body.code, "PASTEL_PERIOD_REQUIRED");

  const created = call(createPastelBatch, db, store, fin.id, {
    body: {
      mode: "test_company_rehearsal",
      invoice_ids: ["inv_hist_1"],
      period: 11,
      idempotency_key: "rehearsal-k1"
    }
  });
  assert.equal(created.statusCode, 201);
  const batch = created.body.data;
  const retry = changes => call(createPastelBatch, db, store, fin.id, {
    body: { mode: "test_company_rehearsal", invoice_ids: ["inv_hist_1"], period: "11",
      idempotency_key: "rehearsal-k1", ...changes }
  });
  const repeat = retry({});
  assert.equal(repeat.statusCode, 200);
  assert.equal(repeat.body.idempotent_replay, true);
  assert.equal(repeat.body.data.id, batch.id);
  for (const change of [{ invoice_ids: ["other"] }, { period: 12 }, { notes: "Different" }, { rehearsal_currency: "USD" }]) {
    const conflict = retry(change);
    assert.equal(conflict.statusCode, 409);
    assert.equal(conflict.body.code, "PASTEL_IDEMPOTENCY_CONFLICT");
    assert.equal(conflict.body.data, undefined);
  }
  assert.equal(db.pastel_export_batches.length, 1);
  assert.match(batch.orac_reference, /^ORAC-PB-\d{4}-0001$/);
  assert.equal(batch.status, "exported_awaiting_reconciliation");
  assert.equal(batch.posted, false);
  assert.equal(batch.accounting_posted, false);
  assert.equal(batch.pastel_document_number, null);
  assert.deepEqual(batch.control_totals, {
    invoice_count: 1,
    header_count: 1,
    detail_count: 2,
    exclusive_total_cents: 50000,
    tax_total_cents: 0,
    inclusive_total_cents: 50000,
    exclusive_total: 500,
    tax_total: 0,
    inclusive_total: 500
  });

  // Download positional Sage Partner Header/Detail CSV and verify format
  const csvRes = call(downloadPastelBatchCsv, db, store, fin.id, { params: { id: batch.id } });
  assert.equal(csvRes.statusCode, 200);
  const lines = csvRes.body.split(/\r?\n/).filter(Boolean);
  assert.equal(lines.length, 3);
  const header = lines[0].split(",");
  assert.equal(header.length, 29);
  assert.deepEqual(header.slice(0, 10), [
    "Header", "INV-2026", " ", " ", "APEX01", "11", "15/11/2026", "PO-APEX-2026-01", "N", "0"
  ]);
  assert.equal(header[11], "ORAC Inv:INV-2026-001");
  assert.equal(header[19], "0");
  assert.equal(header[20], "15/12/2026");
  assert.equal(header[24], "1.000000");
  assert.equal(lines[1], "Detail,0.00,1.0000,400.00,400.00,,02,0,0,4010000,Field service labour,6,,");
  assert.equal(lines[2], "Detail,0.00,1.0000,100.00,100.00,,02,0,0,4100000,Wear liner plates,6,,");

  db.pastel_export_batches.push({ id: "old-format", positional_csv: "obsolete sample" });
  const obsolete = call(downloadPastelBatchCsv, db, store, fin.id, { params: { id: "old-format" } });
  assert.equal(obsolete.statusCode, 409);
  assert.equal(obsolete.body.code, "PASTEL_BATCH_FORMAT_SUPERSEDED");

  // Duplicate invoice prevention blocks re-exporting inv_hist_1
  const dupAttempt = call(createPastelBatch, db, store, fin.id, {
    body: { mode: "test_company_rehearsal", invoice_ids: ["inv_hist_1"], period: 11 }
  });
  assert.equal(dupAttempt.statusCode, 409);
  assert.equal(dupAttempt.body.code, "PASTEL_DUPLICATE_INVOICE_BLOCKED");

  // Reconciling with mismatched control totals fails
  const badTieOut = call(reconcilePastelBatch, db, store, fin.id, {
    params: { id: batch.id },
    body: {
      outcome: "reconciled",
      pastel_document_number: "IN990001",
      confirmed_exclusive_total: 499,
      confirmed_tax_total: 0,
      confirmed_inclusive_total: 499
    }
  });
  assert.equal(badTieOut.statusCode, 409);
  assert.equal(badTieOut.body.code, "PASTEL_CONTROL_TOTAL_MISMATCH");

  // Reconcile validly -> records Pastel document number separately from ORAC reference & unlocks rehearsal gate
  const reconciled = call(reconcilePastelBatch, db, store, fin.id, {
    params: { id: batch.id },
    body: {
      outcome: "reconciled",
      pastel_document_number: "IN100042",
      codes_verified: true,
      confirmed_exclusive_total: 500,
      confirmed_tax_total: 0,
      confirmed_inclusive_total: 500,
      notes: "Tied out in Pastel Test Company"
    }
  });
  assert.equal(reconciled.statusCode, 200);
  assert.equal(reconciled.body.data.status, "reconciled");
  assert.equal(reconciled.body.data.orac_reference, batch.orac_reference);
  assert.equal(reconciled.body.data.pastel_document_number, "IN100042");
  assert.equal(reconciled.body.data.rehearsal_passed, true);
  assert.equal(reconciled.body.data.accounting_posted, false);

  const overviewAfter = call(getPastelBatches, db, store, fin.id);
  assert.equal(overviewAfter.body.data.rehearsal_reconciled, true);
  assert.equal(overviewAfter.body.data.live_posting_eligible, false);
  // Still blocks duplicate export of inv_hist_1 after reconciliation
  assert.equal(retry({ mode: "production_staged" }).body.code, "PASTEL_IDEMPOTENCY_CONFLICT");
  assert.equal(overviewAfter.body.data.eligible_invoices[0].eligible_for_batch, false);
  assert.equal(overviewAfter.body.data.eligible_invoices[0].already_batched, true);

  // Add a second invoice and prove failed import keeps posted = false cleanly
  db.invoices.push({
    id: "inv_fail_test",
    invoice_number: "INV-2026-002",
    dispatch_card_id: "d_1",
    purchase_order_id: "po_1",
    status: "issued",
    total_amount: 100,
    generated_at: "2026-11-16T10:00:00Z"
  });
  db.invoice_lines.push({
    id: "il_3",
    invoice_id: "inv_fail_test",
    description: "Follow-up callout",
    quantity: 4,
    unit_price: 25,
    line_total: 100,
    gl_account_code: "SALES-SERVICE",
    cost_center: "FIELD"
  });

  const batch2 = call(createPastelBatch, db, store, fin.id, {
    body: { mode: "production_staged", invoice_ids: ["inv_fail_test"], period: 11 }
  });
  assert.equal(batch2.statusCode, 201);
  assert.equal(db.pastel_export_lines.find(line => line.invoice_id === "inv_fail_test").sage_due_date, "16/11/2026");
  assert.equal(batch2.body.data.posted, false);

  const failedRes = call(reconcilePastelBatch, db, store, fin.id, {
    params: { id: batch2.body.data.id },
    body: { outcome: "failed", failure_reason: "Test period locked in Pastel" }
  });
  assert.equal(failedRes.statusCode, 200);
  assert.equal(failedRes.body.data.status, "failed");
  assert.equal(failedRes.body.data.posted, false);
  assert.equal(failedRes.body.data.accounting_posted, false);
  assert.equal(failedRes.body.data.pastel_document_number, null);
});

test("Pastel demo export uses the approved currency, item, store, period and tax mapping", () => {

  const actor = { id: "local-demo-finance" };
  let sequence = 0;
  const store = { id: (prefix) => prefix + "-" + (++sequence), audit() {} };
  const db = {
    clients: [{ id: "demo", name: "Albott Limited" }],
    invoices: [{
      id: "demo-invoice",
      invoice_number: "ORDEMO02",
      client_id: "demo",
      status: "Issued",
      generated_at: "2026-12-11T10:00:00+02:00",
      currency: "ZAR",
      tax_status: "taxable",
      pre_tax_total_cents: 300000,
      tax_total_cents: 45000,
      total_amount: 3450
    }],
    invoice_lines: [{
      id: "demo-line",
      invoice_id: "demo-invoice",
      description: "Accounting Software",
      quantity: 1,
      line_total: 3000,
      gl_account_code: "SALES-MATERIALS",
      pastel_item_code: "ACC/LOC",
      pastel_store_code: "JHB"
    }]
  };
  const payload = { mode: "test_company_rehearsal", invoice_ids: ["demo-invoice"], period: 10 };

  assert.throws(
    () => updatePastelMappingConfig(db, store, actor, {
      customer_codes: { demo: "ABB029" },
      tax_rates: { "15": 15 }
    }),
    { code: "PASTEL_TAX_RATE_INVALID" }
  );
  assert.equal(db.clients[0].pastel_account_code, undefined);
  updatePastelMappingConfig(db, store, actor, { mode: "test_company_rehearsal", customer_codes: { demo: "ABB029" } });
  assert.throws(() => createPastelExportBatch(db, store, actor, payload), {
    code: "PASTEL_HOME_CURRENCY_MISSING"
  });

  updatePastelMappingConfig(db, store, actor, {
    mode: "test_company_rehearsal",
    customer_codes: { demo: "ABB029" },
    home_currency: "ZAR",
    customer_terms: { demo: { basis: "invoice_date", days: 0 } },
    tax_codes: { taxable: "15" },
    tax_rates: { "15": 0.15 }
  });

  const { batch } = createPastelExportBatch(db, store, actor, payload);
  const [header, detail] = batch.positional_csv.split("\r\n").map((row) => row.split(","));
  assert.equal(header.length, 29);
  assert.deepEqual(header.slice(4, 7), ["ABB029", "10", "11/12/2026"]);
  assert.equal(header[20], "11/12/2026");
  assert.equal(header[24], "1.000000");
  assert.deepEqual(detail, [
    "Detail", "0.00", "1.0000", "3000.00", "3450.00", "EACH", "15", "0", "0",
    "ACC/LOC", "Accounting Software", "4", "", "JHB"
  ]);
  assert.equal(batch.control_totals.exclusive_total, 3000);
  assert.equal(batch.control_totals.tax_total, 450);
  assert.equal(batch.control_totals.inclusive_total, 3450);
  assert.equal(batch.accounting_posted, false);
});

test("Ridgeline rehearsal keeps the full labour amount and records a currency assumption only in the batch", () => {
  const source = new URL("../scripts/pilot-fixture/fixture-scenarios.source.json", import.meta.url);
  const { records: db } = buildFixtureRecords(JSON.parse(readFileSync(source, "utf8")));
  db.audit_logs = [];
  const store = makeStore();
  const actor = { id: "fixture-review" };
  const mode = "test_company_rehearsal";
  const payload = { mode, period: 8, invoice_ids: ["fx_inv_002"] };
  const create = () => createPastelExportBatch(db, store, actor, payload);
  const update = values => updatePastelMappingConfig(db, store, actor, { mode, ...values });
  const overview = () => listPastelBatchesOverview(db, mode);
  const invoice = () => overview().eligible_invoices.find(inv => inv.invoice_number === "FX-INV-002");
  assert.equal(invoice().inclusive_amount, 960);
  assert.equal(invoice().currency, "");
  update({ customer_codes: { fx_uat_cli_01: "URID01" } });
  assert.throws(create, { code: "PASTEL_HOME_CURRENCY_MISSING" });
  update({ home_currency: "USD" });
  assert.throws(create, { code: "PASTEL_TAX_MAPPING_MISSING" });
  update({ tax_codes: { unconfigured: "00" }, tax_rates: { "00": 0 } });
  assert.throws(create, { code: "PASTEL_GL_CODE_MISSING" });
  update({ gl_accounts: { "SALES-SERVICE": "1000/000" } });
  assert.throws(create, { code: "PASTEL_REHEARSAL_CURRENCY_REQUIRED" });
  payload.rehearsal_currency = "USD";
  assert.throws(create, { code: "PASTEL_PAYMENT_TERMS_REQUIRED" });
  assert.equal(invoice().eligible_for_batch, false);
  update({ customer_terms: { fx_uat_cli_01: { basis: "month_end", days: 30 } } });
  assert.equal(invoice().sage_due_date, "30/09/2026");
  const { batch } = create();
  assert.equal(batch.positional_csv.split(",")[20], "30/09/2026");
  assert.equal(db.pastel_export_lines[0].sage_due_date, "30/09/2026");
  assert.equal(batch.currency, "USD");
  assert.match(batch.positional_csv, /,URID01,8,26\/08\/2026,FX-PO-002,/);
  assert.match(batch.positional_csv, /Detail,0.00,1.0000,960.00,960.00,,00,0,0,1000000,Field service labour,6,,/);
  assert.equal(db.invoice_lines.find(line => line.invoice_id === "fx_inv_002").quantity, 80);
  const totals = { outcome: "reconciled", pastel_document_number: "IN000001",
    confirmed_exclusive_total: "960", confirmed_inclusive_total: "960" };
  const reconcile = () => reconcilePastelExportBatch(db, store, actor, batch.id, totals);
  assert.throws(reconcile, { code: "PASTEL_CONTROL_TOTAL_INVALID" });
  totals.confirmed_tax_total = "0";
  assert.throws(reconcile, { code: "PASTEL_CODES_UNVERIFIED" });
  totals.codes_verified = true;
  assert.equal(reconcile().accounting_posted, false);
  assert.equal(overview().rehearsal_reconciled, false);
  assert.equal(invoice().currency, "");
});

test("Pastel keeps the recorded due date, validates dates and only uses explicit customer terms when missing", () => {
  const db = seedFixtureDb();
  const store = makeStore();
  const actor = { id: "fixture-review" };
  const mode = "test_company_rehearsal";
  const inv = db.invoices.find(row => row.id === "inv_hist_1");
  const update = rule => updatePastelMappingConfig(db, store, actor, { mode, customer_terms: { c_apex: rule } });
  const row = () => listPastelBatchesOverview(db, mode).eligible_invoices.find(item => item.invoice_id === inv.id);
  const create = () => createPastelExportBatch(db, store, actor, { mode, period: 2, invoice_ids: [inv.id] });
  updatePastelMappingConfig(db, store, actor, { mode, home_currency: "USD", customer_codes: { c_apex: "APEX01" },
    gl_accounts: { "SALES-SERVICE": "4010/000", "SALES-MATERIALS": "4100/000" },
    tax_codes: { unconfigured: "02" }, tax_rates: { "02": 0 } });
  for (const days of [-1, 0.25, "30", null, true, 10000]) {
    assert.throws(() => update({ basis: "invoice_date", days }), { code: "PASTEL_PAYMENT_TERMS_INVALID" });
  }
  assert.throws(() => update({ basis: "month", days: 2 }), { code: "PASTEL_PAYMENT_TERMS_INVALID" });
  inv.invoice_date = "2028-02-12";
  update({ basis: "month_end", days: 1 });
  assert.equal(row().sage_due_date, "01/03/2028");
  update(null);
  assert.throws(create, { code: "PASTEL_PAYMENT_TERMS_REQUIRED" });
  update({ basis: "invoice_date", days: 17 });
  assert.equal(row().sage_due_date, "29/02/2028");
  for (const invalid of ["2028-02-30", "2028-02-11", "yesterday", false]) {
    inv.due_date = invalid;
    assert.equal(row().eligible_for_batch, false);
    assert.throws(create, { code: "PASTEL_DUE_DATE_INVALID" });
  }
  inv.due_date = "2028-03-02";
  assert.equal(row().due_date_basis, "recorded");
  const { batch, lines } = create();
  assert.equal(batch.positional_csv.split(",")[6], "12/02/2028");
  assert.equal(batch.positional_csv.split(",")[20], "02/03/2028");
  assert.equal(lines[0].sage_due_date, "02/03/2028");
});

test("A customer-only update keeps old defaults out of the active target", () => {
  const db = seedFixtureDb();
  const store = makeStore();
  const mode = "test_company_rehearsal";
  db.company_profile = { pastel_rehearsal_mapping: {
    home_currency: "USD", gl_accounts: { "SALES-SERVICE": "4000/000" },
    tax_codes: { unconfigured: "00" }, tax_rates: { "00": 0 }
  } };
  updatePastelMappingConfig(db, store, findUser(db, roles.FINANCE), { mode, customer_codes: { c_apex: "APEX01" } });
  const { mapping } = listPastelBatchesOverview(db, mode);
  assert.equal(mapping.previous_settings.home_currency, "USD");
  assert.equal(mapping.home_currency, "");
  assert.equal(mapping.customer_codes.c_apex, "APEX01");
  assert.equal(mapping.gl_accounts["SALES-SERVICE"], "");
});
