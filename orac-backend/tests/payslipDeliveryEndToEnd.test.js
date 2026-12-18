// 3 h + 4 h approved on two Job Cards, one date -> worker month -> own Worksheet -> encrypted payslip -> captured mail.
// Uses the REAL payroll, issuance and email handlers; only transport is replaced by a capture. Fictional data.
// Needs the full checkout (and python3 + pypdf for the PDF-opening assertions). Skipped elsewhere.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

const load = (p) => import(p).catch(() => null);
const [payroll, own, mail, fx] = await Promise.all([
  load("../src/payroll.js"), load("../src/controllers/ownPayslipsController.js"),
  load("../src/controllers/payslipEmailController.js"), load("./helpers/worksheetRegisterFixture.js")
]);
const { buildWorkerMonthChain } = await import("../src/modules/payroll-delivery/payChain.js");
const { separationProblems } = await import("../src/modules/payroll-delivery/payslipSecrets.js");
const { assertVerificationSafe } = await import("../src/modules/payroll-delivery/clientMailAcceptance.js");

const MONTH = "2026-12", DAY = "2026-12-07", PIN = "739104"; // fictional attendance PIN
const hours = (normal) => ({ normal, ot_15: 0, ot_20: 0 });
const addr = (id) => `${id}@example.invalid`;

function build() {
  const db = fx.makeDb();
  for (const [id, code] of [["u_tech1", "260001"], ["u_tech2", "260002"]]) {
    Object.assign(db.users.find((u) => u.id === id), { employee_code: code, email: addr(id), is_active: true });
  }
  db.quotes = [{ id: "qA", client_id: "c_test" }, { id: "qB", client_id: "c_test" }];
  db.dispatch_cards = [{ id: "jA", quotation_id: "qA", dispatch_number: "JOB-A" }, { id: "jB", quotation_id: "qB", dispatch_number: "JOB-B" }];
  fx.addTimesheet(db, { id: "tA", dispatch: "jA", date: DAY, breakdown: hours(3), start_time: "07:00", end_time: "10:00" });
  fx.addTimesheet(db, { id: "tB", dispatch: "jB", date: DAY, breakdown: hours(4), start_time: "11:00", end_time: "15:00" });
  [["WS-A", "tA", 3], ["WS-B", "tB", 4]].forEach(([reference, record, n], i) => db.worksheet_registers.push({
    id: `reg_${i + 1}`, reference, status: "Approved", period: { start: "2026-12-01", end: "2026-12-31" },
    roster: [{ key: "t_u_tech1", technician_id: "u_tech1", display_name: "Test Worker One" }],
    lines: [{ roster_key: "t_u_tech1", date: DAY, carry_over: false, ...hours(n), sources: [{ source_type: "timesheet", record_id: record, row_index: 0 }] }]
  }));
  const row = (worker_id, employee_code, net) => ({ worker_id, employee_code, gross_minor: net, deductions_minor: 0, net_minor: net });
  db.payslip_import_batches = [
    { id: "pb-both", status: "approved", source_revision: 1, currency: "USD", period_start: "2026-12-01", period_end: "2026-12-31", approved_at: "2026-12-31T10:00:00.000Z", rows: [row("u_tech1", "260001", 9000), row("u_tech2", "260002", 12345)] },
    { id: "pb-only1", status: "approved", source_revision: 1, currency: "USD", period_start: "2026-11-01", period_end: "2026-11-30", approved_at: "2026-11-30T10:00:00.000Z", rows: [row("u_tech1", "260001", 7000)] }
  ];
  db.company_profile = db.company_profile || {};
  db.audit_logs ||= [];
  return db;
}

const store = { audit(db, actor, entity_type, entity_id, action, old_values, new_values) { db.audit_logs.push({ entity_type, entity_id, action, actor_id: actor.id, old_values, new_values }); } };
let db;
async function call(fn, userId, params = {}, body = {}) {
  const res = { headers: {}, code: 200, set(k, v) { this.headers[k.toLowerCase()] = v; return this; }, status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; }, attachment() { return this; }, type() { return this; }, send(b) { this.bytes = b; return this; } };
  const req = { db, user: { id: userId }, params, body, store, checkpointWrite: async () => db };
  await fn(req, res);
  return res;
}
const opens = (bytes, password) => spawnSync(process.env.ORAC_PAYSLIP_PYTHON || "python3", ["-I", "-c",
  "import sys,json,base64,io\nfrom pypdf import PdfReader\nd=json.load(sys.stdin)\nr=PdfReader(io.BytesIO(base64.b64decode(d['b'])))\nassert r.is_encrypted\nassert not r.decrypt('')\nassert r.decrypt(d['p'])\nprint(' '.join(r.pages[0].extract_text().split()))"],
  { input: JSON.stringify({ b: bytes.toString("base64"), p: password }), timeout: 10000, encoding: "utf8" });
const havePdfTools = spawnSync(process.env.ORAC_PAYSLIP_PYTHON || "python3", ["-c", "import pypdf"]).status === 0;
// The payslip is encrypted by the same Python tool the server image installs (requirements-payslip-pdf.txt). Without it the
// server rightly answers "temporarily unavailable", so there is nothing to test.
const skip = (!payroll || !own || !mail || !fx) ? "needs full checkout"
  : !havePdfTools && "needs python3 with pypdf; CI installs requirements-payslip-pdf.txt";

test("approved 3 h + 4 h flow into one month, one Worksheet, one protected payslip, one captured email", { skip }, async () => {
  assertVerificationSafe({ COMMUNICATIONS_DRY_RUN: "true" });
  process.env.ORAC_PAYSLIP_ISSUANCE_KEYS = JSON.stringify({ k1: "11".repeat(32) });
  process.env.ORAC_PAYSLIP_ISSUANCE_ACTIVE_KEY = "k1";
  db = build();

  // 1. approved hours -> month report and Pastel payroll rows (existing code)
  const month = payroll.computeTechnicianPayroll(db, MONTH);
  const employee = month.employees.find((e) => e.technician_id === "u_tech1");
  const csv = payroll.buildPastelPayrollCsv(month, { header: false });
  assert.deepEqual(month.warnings, []);
  assert.equal(employee.total_hours, 7);
  assert.equal(employee.days_worked, 1);

  // 2. same worker, code, month and approved import -> individual Worksheet
  const user = db.users.find((u) => u.id === "u_tech1");
  const chain = buildWorkerMonthChain({ month: MONTH, workerId: "u_tech1", user, employee, payrollCsv: csv, batch: db.payslip_import_batches[0] });
  assert.deepEqual(chain.problems, []);
  assert.deepEqual(chain.worksheet.by_date, [{ date: DAY, hours: 7, jobs: ["JOB-A", "JOB-B"] }]);

  // 3. worker prepares own payslip; password stays private and strong
  const issued = await call(own.issueOwnPayslip, "u_tech1", { id: "pb-both" });
  assert.equal(issued.code, 201, JSON.stringify(issued.body));
  const again = await call(own.issueOwnPayslip, "u_tech1", { id: "pb-both" });
  assert.equal(again.code, 200);
  const { body: { data: { password } } } = await call(own.getOwnPayslipPassword, "u_tech1", { id: "pb-both" });
  const pdf = (await call(own.getOwnPayslipPdf, "u_tech1", { id: "pb-both" })).bytes;
  assert.deepEqual(separationProblems({ password, pin: PIN, haystacks: { db: JSON.stringify(db), pdf, audit: JSON.stringify(db.audit_logs) } }), []);
  assert.equal(db.audit_logs.filter((a) => a.action === "PAYSLIP_ISSUED").length, 1, "issued once, replay adds no audit row");
  if (havePdfTools) {
    const opened = opens(pdf, password);
    assert.equal(opened.status, 0, opened.stderr);
    assert.match(opened.stdout, /260001/);
    assert.match(opened.stdout, /90\.00/);
    assert.doesNotMatch(opened.stdout, /260002|123\.45/);
  }

  // 4. verified email contact -> captured (not live) delivery
  const sent = [];
  const handlers = mail.createPayslipEmailHandlers({
    transmit: async (m) => { sent.push(m); return { success: true, mode: "live-smtp", messageId: m.messageId }; },
    ready: () => true, allowed: (a) => a.endsWith("@example.invalid"), now: () => Date.now()
  });
  db.payslip_email_contacts = ["u_tech1", "u_tech2"].map((id) => ({ worker_id: id, email: addr(id), session_version: 0, verified_at: Date.now(), requests: [] }));
  const delivered = await call(handlers.send, "u_tech1", { id: "pb-both" });
  assert.equal(delivered.body.data.status, "provider_accepted");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, addr("u_tech1"));
  assert.equal(createHash("sha256").update(sent[0].attachments[0].content).digest("hex"), createHash("sha256").update(pdf).digest("hex"));
  assert.ok(/\/Encrypt\s+\d+\s+\d+\s+R/.test(sent[0].attachments[0].content.toString("latin1")));
  assert.equal(sent[0].body.includes(password), false, "password is not in the email");
  assert.equal(JSON.stringify(sent[0]).includes(password), false);
  const replay = await call(handlers.send, "u_tech1", { id: "pb-both" });
  assert.equal(replay.body.data.status, "provider_accepted");
  assert.equal(sent.length, 1, "a retry does not send again");
  const actions = db.audit_logs.map((a) => a.action);
  assert.equal(actions.filter((a) => a === "PAYSLIP_EMAIL_RESERVED").length, 1);
  assert.equal(db.audit_logs.find((a) => a.action === "PAYSLIP_EMAIL_OUTCOME").new_values.status, "provider_accepted");
  assert.equal(JSON.stringify(db.audit_logs).includes(password), false);
});

test("wrong worker, Finance and unprepared payslips are refused and send nothing", { skip }, async () => {
  process.env.ORAC_PAYSLIP_ISSUANCE_KEYS = JSON.stringify({ k1: "11".repeat(32) });
  process.env.ORAC_PAYSLIP_ISSUANCE_ACTIVE_KEY = "k1";
  db = build();
  await call(own.issueOwnPayslip, "u_tech1", { id: "pb-only1" });
  const sent = [];
  const handlers = mail.createPayslipEmailHandlers({ transmit: async (m) => { sent.push(m); return { success: true, mode: "live-smtp", messageId: m.messageId }; }, ready: () => true, allowed: () => true });
  db.payslip_email_contacts = ["u_tech1", "u_tech2"].map((id) => ({ worker_id: id, email: addr(id), session_version: 0, verified_at: Date.now(), requests: [] }));
  for (const fn of [own.issueOwnPayslip, own.getOwnPayslipPassword, own.getOwnPayslipPdf]) {
    assert.equal((await call(fn, "u_tech2", { id: "pb-only1" })).code, 404, "worker 2 has no row in worker 1's batch");
  }
  assert.equal((await call(handlers.send, "u_tech2", { id: "pb-only1" })).code, 404);
  assert.equal((await call(handlers.send, "u_tech2", { id: "pb-both" })).code, 404, "own batch but not prepared yet");
  for (const fn of [own.issueOwnPayslip, own.getOwnPayslipPdf, handlers.send]) {
    await assert.rejects(() => call(fn, "u_fin", { id: "pb-both" }), undefined, "Finance has no own-payslip permission");
  }
  assert.equal(sent.length, 0);
  assert.equal(db.audit_logs.filter((a) => a.action.startsWith("PAYSLIP_EMAIL")).length, 0);
  const a = (await call(own.issueOwnPayslip, "u_tech1", { id: "pb-both" })).body.data.reference;
  const b = (await call(own.issueOwnPayslip, "u_tech2", { id: "pb-both" })).body.data.reference;
  assert.notEqual(a, b, "each worker gets their own document reference");
});
