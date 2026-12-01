import assert from "node:assert/strict";
import test from "node:test";
import { resolveApprovedRegisterCoverage, v5InvoiceDraftWorkspace, buildV5InvoiceCandidate } from "../src/v5InvoiceWriter.js";
import { createV5ClientSupervisorContact, recordV5PaperSignature, confirmV5Timesheet } from "../src/controllers/v5SignatureController.js";
import { v5SignatureState } from "../src/v5SignatureEvidence.js";
import { call, contactBody, database, paperBody, withV5 } from "./helpers/v5SignatureFixture.js";

function withWriter(callback) {
  const priorWriter = process.env.ORAC_V5_INVOICE_WRITER;
  const priorJson = process.env.ORAC_V5_INVOICE_JSON_SINGLE_PROCESS;
  process.env.ORAC_V5_INVOICE_WRITER = "enabled";
  process.env.ORAC_V5_INVOICE_JSON_SINGLE_PROCESS = "acknowledged";
  try { return withV5(callback); } finally {
    if (priorWriter === undefined) delete process.env.ORAC_V5_INVOICE_WRITER; else process.env.ORAC_V5_INVOICE_WRITER = priorWriter;
    if (priorJson === undefined) delete process.env.ORAC_V5_INVOICE_JSON_SINGLE_PROCESS; else process.env.ORAC_V5_INVOICE_JSON_SINGLE_PROCESS = priorJson;
  }
}

function readyDb() {
  const db = database();
  Object.assign(db.quotes[0], {
    client_id: "client-100",
    currency: "USD",
    tax_status: "unconfigured",
    commercial_acceptance_po_id: "po-1"
  });
  Object.assign(db.quote_lines[0], { quantity: 16, unit_price_cents: 2500, currency: "USD" });
  db.purchase_orders = [{ id: "po-1", quotation_id: "quote-1", po_reference: "PO-V5-1", po_amount: 1000, status: "verified" }];
  db.dispatch_cards[0].purchase_order_id = "po-1";
  const contact = call(createV5ClientSupervisorContact, db, "sales-1", { params: { id: "job-1" }, body: contactBody() }).body.data;
  call(recordV5PaperSignature, db, "sales-1", { params: { id: "ws-1" }, body: paperBody(contact.id) });
  const state = v5SignatureState(db, db.field_worksheets[0]);
  call(confirmV5Timesheet, db, "sup-1", { params: { id: "ws-1" }, body: { evidence_id: state.evidence.id, hours_hash: state.current_hash, attest: true } });

  db.worksheet_registers = [{
    id: "reg-1",
    reference: "WSR-2026-0001",
    client_id: "client-100",
    quote_id: "quote-1",
    status: "Approved",
    approved_at: "2026-10-07T08:00:00.000Z",
    lines_hash: "hash-reg-1",
    roster: [{ key: "r-1", technician_id: "tech-1", name: "Technician One" }],
    lines: [{ roster_key: "r-1", date: "2026-10-05", worksheet_id: "ws-1", hours: 9 }]
  }];

  return db;
}

test("resolveApprovedRegisterCoverage matches explicit worksheet_id in approved register", () => withV5(() => {
  const db = readyDb();
  const quote = db.quotes[0];
  const source = db.field_worksheets[0];

  const coverage = resolveApprovedRegisterCoverage(db, source, quote);
  assert.ok(coverage);
  assert.equal(coverage.register_id, "reg-1");
  assert.equal(coverage.register_reference, "WSR-2026-0001");
  assert.equal(coverage.coverage_type, "explicit_source");
}));

test("resolveApprovedRegisterCoverage matches roster key and work date when worksheet_id not explicitly linked", () => withV5(() => {
  const db = readyDb();
  delete db.worksheet_registers[0].lines[0].worksheet_id;
  const quote = db.quotes[0];
  const source = db.field_worksheets[0];

  const coverage = resolveApprovedRegisterCoverage(db, source, quote);
  assert.ok(coverage);
  assert.equal(coverage.register_id, "reg-1");
  assert.equal(coverage.coverage_type, "roster_date");
}));

test("resolveApprovedRegisterCoverage ignores unapproved registers or cross-tenant registers", () => withV5(() => {
  const db = readyDb();
  db.worksheet_registers[0].status = "Draft";
  const quote = db.quotes[0];
  const source = db.field_worksheets[0];

  assert.equal(resolveApprovedRegisterCoverage(db, source, quote), null);

  db.worksheet_registers[0].status = "Approved";
  db.worksheet_registers[0].client_id = "other-client";
  assert.equal(resolveApprovedRegisterCoverage(db, source, quote), null);
}));

test("V5 draft workspace exposes approved register coverage on available labour sources", () => withWriter(() => {
  const db = readyDb();
  const workspace = v5InvoiceDraftWorkspace(db, "job-1", { storeDriver: "json" });
  assert.equal(workspace.error, undefined);
  const line = workspace.data.lines.find((l) => l.quote_line_id === "line-1");
  assert.ok(line);
  assert.equal(line.available_sources.length, 1);
  assert.deepEqual(line.available_sources[0].register_coverage, {
    register_id: "reg-1",
    register_reference: "WSR-2026-0001",
    register_line_date: "2026-10-05",
    coverage_type: "explicit_source",
    approved_at: "2026-10-07T08:00:00.000Z",
    lines_hash: "hash-reg-1"
  });
}));

test("buildV5InvoiceCandidate attaches register_ids and register references to candidate sources", () => withWriter(() => {
  const db = readyDb();
  const requested = [{
    quote_line_id: "line-1",
    sources: [{ source_type: "field_worksheet", source_id: "ws-1", quantity: 9 }]
  }];
  const candidateResult = buildV5InvoiceCandidate(db, "job-1", requested, { storeDriver: "json" });
  assert.equal(candidateResult.error, undefined);
  const candidate = candidateResult.data;
  assert.deepEqual(candidate.register_ids, ["reg-1"]);
  assert.equal(candidate.lines[0].sources[0].register_id, "reg-1");
  assert.equal(candidate.lines[0].sources[0].register_reference, "WSR-2026-0001");
}));

test("V5 writer blocks candidate if policy requires worksheet register coverage and none exists", () => withWriter(() => {
  const db = readyDb();
  db.company_profile.policy = { require_worksheet_register_coverage: true };
  db.worksheet_registers = []; // Remove registers

  const requested = [{
    quote_line_id: "line-1",
    sources: [{ source_type: "field_worksheet", source_id: "ws-1", quantity: 9 }]
  }];
  const candidateResult = buildV5InvoiceCandidate(db, "job-1", requested, { storeDriver: "json" });
  assert.ok(candidateResult.error);
  assert.equal(candidateResult.error.code, "V5_REGISTER_COVERAGE_REQUIRED");
}));
