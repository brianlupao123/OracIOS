// One worker, one date, several approved Worksheets. Fictional data only.
// Different proven work is added together; copies, replaced revisions and unclear
// records never add hours. The main case runs the real Worksheet handlers.
import test from "node:test";
import assert from "node:assert/strict";

import { computeTechnicianPayroll, buildPastelPayrollCsv } from "../src/payroll.js";
import { getTechnicianPayrollReport, exportTechnicianPayrollPastel } from "../src/controllers/reportsController.js";
import {
  createWorksheetRegister, acknowledgeRegisterExceptions, submitWorksheetRegister, reviewWorksheetRegister
} from "../src/controllers/worksheetRegisterController.js";
import { makeDb, makeRes, req, addTimesheet } from "./helpers/worksheetRegisterFixture.js";

const DAY = "2026-12-07"; // a Monday
const MONTH = "2026-12";
const hours = (normal, ot_15 = 0, ot_20 = 0) => ({ normal, ot_15, ot_20 });

// Job A and Job B belong to one client on two quotations; Job C is another client's.
function baseDb() {
  const db = makeDb();
  db.users.find((u) => u.id === "u_tech1").employee_code = "260001";
  db.users.find((u) => u.id === "u_tech2").employee_code = "260002";
  db.quotes = [{ id: "qA", client_id: "c_test" }, { id: "qB", client_id: "c_test" }, { id: "qC", client_id: "c_other" }];
  db.dispatch_cards = [
    { id: "jA", quotation_id: "qA", dispatch_number: "JOB-A" },
    { id: "jB", quotation_id: "qB", dispatch_number: "JOB-B" },
    { id: "jC", quotation_id: "qC", dispatch_number: "JOB-C" }
  ];
  return db;
}

// An Approved Worksheet line built straight from the given source records.
let lineSeq = 0;
function approved(db, reference, sources, breakdown, { technician_id = "u_tech1", name = "Test Worker One", date = DAY, source_type = "timesheet" } = {}) {
  lineSeq += 1;
  const key = technician_id ? `t_${technician_id}` : "n_worker";
  db.worksheet_registers.push({
    id: `reg_${String(lineSeq).padStart(4, "0")}`, reference, status: "Approved", period: { start: "2026-12-01", end: "2026-12-31" },
    roster: [{ key, technician_id, display_name: name }],
    lines: [{ roster_key: key, date, carry_over: false, ...breakdown, sources: sources.map((record_id) => ({ source_type, record_id, row_index: 0 })) }]
  });
}
const timesheet = (db, id, dispatch, breakdown, start_time = "", end_time = "", extra = {}) =>
  Object.assign(addTimesheet(db, { id, dispatch, date: DAY, breakdown, start_time, end_time }), extra);

const worker = (db) => computeTechnicianPayroll(db, MONTH).employees.find((e) => e.technician_id === "u_tech1");
const codes = (db) => computeTechnicianPayroll(db, MONTH).warnings.map((w) => w.code);
const csvRows = (db) => buildPastelPayrollCsv(computeTechnicianPayroll(db, MONTH), { header: false }).trim().split("\r\n");
// The answer must not depend on which Worksheet happens to come first.
function bothOrders(build, check) {
  for (const reversed of [false, true]) {
    const db = build();
    if (reversed) {
      const ids = db.worksheet_registers.map((r) => r.id);
      db.worksheet_registers.forEach((r, i) => { r.id = ids[ids.length - 1 - i]; });
    }
    check(db, reversed ? "reversed" : "original");
  }
}

// ---- through the real Worksheet handlers ----
function call(fn, db, user, body = {}, params = {}, query = {}) {
  const res = makeRes();
  res.headers = {};
  res.header = (k, v) => { res.headers[k.toLowerCase()] = v; return res; };
  res.send = (b) => { res.body = b; return res; };
  fn({ ...req(db, user, body, params), query }, res);
  return res;
}
function approveThroughHandlers(db, title, scope) {
  const created = call(createWorksheetRegister, db, "u_ops", {
    title, period_start: "2026-12-01", period_end: "2026-12-31",
    scope: { project_title: title, department_section: "", ...scope }, roster: [{ technician_id: "u_tech1", group: "Fitters" }]
  });
  assert.equal(created.statusCode, 200, JSON.stringify(created.body));
  const id = created.body.data.id;
  const record = db.worksheet_registers.find((r) => r.id === id);
  const keys = record.exceptions.filter((e) => e.severity === "warning" && !e.acknowledged_at).map((e) => e.key);
  if (keys.length) {
    const ack = call(acknowledgeRegisterExceptions, db, "u_ops", { keys, note: "Checked against the signed paper" }, { id });
    assert.equal(ack.statusCode, 200, JSON.stringify(ack.body));
  }
  const submitted = call(submitWorksheetRegister, db, "u_ops", {}, { id });
  assert.equal(submitted.statusCode, 200, JSON.stringify(submitted.body));
  const reviewed = call(reviewWorksheetRegister, db, "u_sup", { decision: "approve" }, { id });
  assert.equal(reviewed.statusCode, 200, JSON.stringify(reviewed.body));
  assert.equal(record.status, "Approved");
  return record;
}

for (const [label, jobB, scopes] of [
  ["two quotations of one client", "jB", [{ client_id: "c_test", quote_id: "qA" }, { client_id: "c_test", quote_id: "qB" }]],
  ["two different clients", "jC", [{ client_id: "c_test" }, { client_id: "c_other" }]]
]) {
  test(`3 h and 4 h on two Job Cards (${label}): report and Pastel review CSV show 7 hours and one day`, () => {
    const db = baseDb();
    timesheet(db, "tA", "jA", hours(3), "07:00", "10:00");
    timesheet(db, "tB", jobB, hours(4), "11:00", "15:00");
    const references = scopes.map((scope, i) => approveThroughHandlers(db, `Worksheet ${i + 1}`, scope).reference);

    const report = call(getTechnicianPayrollReport, db, "u_fin", {}, {}, { month: MONTH });
    assert.equal(report.statusCode, 200);
    const [row] = report.body.data.employees;
    assert.deepEqual([row.normal_hours, row.overtime_15_hours, row.overtime_20_hours, row.total_hours, row.days_worked], [7, 0, 0, 7, 1]);
    assert.equal(row.daily, undefined, "per-day lines stay out of the report response");
    assert.equal(report.body.data.totals.total_hours, 7);
    assert.equal(report.body.data.totals.days_worked, 1);
    assert.deepEqual(report.body.data.warnings, []);
    assert.deepEqual(report.body.data.source_registers, [...references].sort());

    const audited = db.audit_logs.length;
    const csv = call(exportTechnicianPayrollPastel, db, "u_fin", {}, {}, { month: MONTH, header: "0" });
    assert.equal(csv.statusCode, 200);
    const jobName = jobB === "jB" ? "JOB-B" : "JOB-C";
    assert.deepEqual(csv.body.trim().split("\r\n").sort(), [`260001,${DAY},NORMAL,3.00,JOB-A`, `260001,${DAY},NORMAL,4.00,${jobName}`]);
    const audit = db.audit_logs.slice(audited).find((a) => a.action === "PASTEL_PAYROLL_EXPORT_GENERATED");
    assert.equal(audit.new_values.totals.total_hours, 7);
    assert.equal(audit.new_values.row_count, 2);
    assert.equal(audit.new_values.accounting_posted, false);
  });
}

test("each job keeps its own Normal, 1.5 and 2.0 hours; nothing is re-classified", () => {
  bothOrders(() => {
    const db = baseDb();
    timesheet(db, "tA", "jA", hours(8, 1), "06:00", "15:00");
    timesheet(db, "tB", "jB", hours(2, 0.5, 1.25), "16:00", "19:45");
    approved(db, "WS-A", ["tA"], hours(8, 1));
    approved(db, "WS-B", ["tB"], hours(2, 0.5, 1.25));
    return db;
  }, (db, order) => {
    const e = worker(db);
    assert.deepEqual([e.normal_hours, e.overtime_15_hours, e.overtime_20_hours, e.total_hours, e.days_worked], [10, 1.5, 1.25, 12.75, 1], order);
    assert.deepEqual(codes(db), [], order);
    assert.equal(csvRows(db).length, 5, order);
  });
});

test("a copy of the same Timesheet in another Worksheet adds no hours, even beside a real second job", () => {
  bothOrders(() => {
    const db = baseDb();
    timesheet(db, "tA", "jA", hours(3), "07:00", "10:00");
    timesheet(db, "tB", "jB", hours(4), "11:00", "15:00");
    approved(db, "WS-A", ["tA"], hours(3));
    approved(db, "WS-B", ["tB"], hours(4));
    approved(db, "WS-A-COPY", ["tA"], hours(3));
    return db;
  }, (db, order) => {
    assert.equal(worker(db).total_hours, 7, order);
    assert.equal(worker(db).days_worked, 1, order);
    assert.deepEqual(codes(db), ["DUPLICATE_WORKER_DATE"], order);
    assert.equal(csvRows(db).length, 2, order);
  });
});

test("a Worksheet that already combines both jobs is not added to a Worksheet for one of them", () => {
  const db = baseDb();
  timesheet(db, "tA", "jA", hours(3), "07:00", "10:00");
  timesheet(db, "tB", "jB", hours(4), "11:00", "15:00");
  approved(db, "WS-BOTH", ["tA", "tB"], hours(7));
  approved(db, "WS-B", ["tB"], hours(4));
  assert.equal(worker(db).total_hours, 7);
  assert.deepEqual(codes(db), ["DUPLICATE_WORKER_DATE"]);
});

test("when a Timesheet was revised, only the current version counts and the second job is still added", () => {
  bothOrders(() => {
    const db = baseDb();
    timesheet(db, "tA", "jA", hours(5), "07:00", "12:00", { superseded_by: "tA2" });
    timesheet(db, "tA2", "jA", hours(3), "07:00", "10:00", { revises_worksheet_id: "tA", root_worksheet_id: "tA" });
    timesheet(db, "tB", "jB", hours(4), "13:00", "17:00");
    approved(db, "WS-OLD", ["tA"], hours(5));
    approved(db, "WS-NEW", ["tA2"], hours(3));
    approved(db, "WS-B", ["tB"], hours(4));
    return db;
  }, (db, order) => {
    const payroll = computeTechnicianPayroll(db, MONTH);
    assert.equal(worker(db).total_hours, 7, order);
    assert.equal(worker(db).days_worked, 1, order);
    assert.deepEqual(payroll.source_registers, ["WS-B", "WS-NEW"], order);
    assert.equal(payroll.warnings.length, 1, order);
    assert.match(payroll.warnings[0].message, /5 hours from WS-OLD were not added/, order);
  });
});

test("a revision is recognised through its history even if its Job Card was changed", () => {
  const db = baseDb();
  timesheet(db, "t1", "jA", hours(3), "07:00", "10:00");
  timesheet(db, "t2", "jA", hours(3), "07:00", "10:00", { revises_worksheet_id: "t1" });
  timesheet(db, "t3", "jB", hours(3), "11:00", "14:00", { revises_worksheet_id: "t2" });
  approved(db, "WS-1", ["t1"], hours(3));
  approved(db, "WS-3", ["t3"], hours(3));
  assert.equal(worker(db).total_hours, 3);
  assert.deepEqual(codes(db), ["DUPLICATE_WORKER_DATE"]);
});

test("a revision history that loops does not hang the report", () => {
  const db = baseDb();
  timesheet(db, "t1", "jA", hours(3), "07:00", "10:00", { revises_worksheet_id: "t2" });
  timesheet(db, "t2", "jA", hours(3), "07:00", "10:00", { revises_worksheet_id: "t1" });
  approved(db, "WS-1", ["t1"], hours(3));
  approved(db, "WS-2", ["t2"], hours(3));
  assert.equal(worker(db).total_hours, 3);
});

test("a replaced Timesheet with no approved replacement adds nothing to another job and is flagged", () => {
  bothOrders(() => {
    const db = baseDb();
    timesheet(db, "tA", "jA", hours(3), "07:00", "10:00", { superseded_by: "tA2" });
    timesheet(db, "tB", "jB", hours(4), "11:00", "15:00");
    approved(db, "WS-OLD", ["tA"], hours(3));
    approved(db, "WS-B", ["tB"], hours(4));
    return db;
  }, (db, order) => {
    assert.equal(worker(db).total_hours, 4, order);
    assert.match(computeTechnicianPayroll(db, MONTH).warnings[0].message, /replaced by a later revision/, order);
  });
});

test("a replaced Timesheet that is the only record for the day keeps its existing treatment", () => {
  const db = baseDb();
  timesheet(db, "tA", "jA", hours(3), "07:00", "10:00", { superseded_by: "tA2" });
  approved(db, "WS-OLD", ["tA"], hours(3));
  assert.equal(worker(db).total_hours, 3);
  assert.deepEqual(codes(db), []);
});

test("jobs that cannot both be real are counted once and flagged", () => {
  for (const [label, jobB, a, b, reason] of [
    ["same Job Card", "jA", [hours(3), "07:00", "10:00"], [hours(4), "11:00", "15:00"], /same Job Card/],
    ["overlapping times", "jB", [hours(3), "07:00", "10:00"], [hours(4), "09:00", "13:00"], /times overlap/],
    ["more than 24 hours", "jB", [hours(13), "", ""], [hours(12), "", ""], /25 hours, which is more than 24/]
  ]) {
    const db = baseDb();
    timesheet(db, "tA", "jA", ...a);
    timesheet(db, "tB", jobB, ...b);
    approved(db, "WS-A", ["tA"], a[0]);
    approved(db, "WS-B", ["tB"], b[0]);
    const { warnings } = computeTechnicianPayroll(db, MONTH);
    assert.equal(worker(db).total_hours, a[0].normal, label);
    assert.equal(warnings.length, 1, label);
    assert.equal(warnings[0].code, "DUPLICATE_WORKER_DATE", label);
    assert.match(warnings[0].message, reason, label);
  }
});

test("back-to-back jobs are not an overlap", () => {
  const db = baseDb();
  timesheet(db, "tA", "jA", hours(3), "07:00", "10:00");
  timesheet(db, "tB", "jB", hours(4), "10:00", "14:00");
  approved(db, "WS-A", ["tA"], hours(3));
  approved(db, "WS-B", ["tB"], hours(4));
  assert.equal(worker(db).total_hours, 7);
  assert.deepEqual(codes(db), []);
});

test("different jobs without recorded times are added, with a note to check the total", () => {
  const db = baseDb();
  timesheet(db, "tA", "jA", hours(3));
  timesheet(db, "tB", "jB", hours(4));
  approved(db, "WS-A", ["tA"], hours(3));
  approved(db, "WS-B", ["tB"], hours(4));
  const { warnings } = computeTechnicianPayroll(db, MONTH);
  assert.equal(worker(db).total_hours, 7);
  assert.deepEqual(warnings.map((w) => w.code), ["MULTIPLE_JOBS_SAME_DATE"]);
  assert.match(warnings[0].message, /WS-A and WS-B.*7 hours/);
});

test("records with an unclear source or job keep the old rule: first Worksheet counts, the rest is flagged", () => {
  const cases = {
    "daily sheet instead of a Timesheet": (db) => approved(db, "WS-X", ["dts_1"], hours(4), { source_type: "daily_timesheet" }),
    "contractor log": (db) => approved(db, "WS-X", ["cls_1"], hours(4), { source_type: "contractor_log" }),
    "Timesheet that no longer exists": (db) => approved(db, "WS-X", ["missing"], hours(4)),
    "no source recorded": (db) => approved(db, "WS-X", [], hours(4)),
    "Timesheet without a Job Card": (db) => { timesheet(db, "tX", null, hours(4), "11:00", "15:00"); approved(db, "WS-X", ["tX"], hours(4)); },
    "Job Card that no longer exists": (db) => { timesheet(db, "tX", "jGone", hours(4), "11:00", "15:00"); approved(db, "WS-X", ["tX"], hours(4)); }
  };
  for (const [label, addUnclear] of Object.entries(cases)) {
    const db = baseDb();
    timesheet(db, "tA", "jA", hours(3), "07:00", "10:00");
    approved(db, "WS-A", ["tA"], hours(3));
    addUnclear(db);
    const { warnings } = computeTechnicianPayroll(db, MONTH);
    assert.equal(worker(db).total_hours, 3, label);
    assert.equal(warnings.length, 1, label);
    assert.equal(warnings[0].code, "DUPLICATE_WORKER_DATE", label);
    assert.match(warnings[0].message, /Counted once \(WS-A\)\. 4 hours from WS-X were not added\./, label);
  }
});

test("a worker matched by name only is not added across Worksheets", () => {
  const db = baseDb();
  const byName = { technician_id: null, name: "Sam Contractor" };
  addTimesheet(db, { id: "tA", technician_id: null, worker_name: "Sam Contractor", dispatch: "jA", date: DAY, breakdown: hours(3), start_time: "07:00", end_time: "10:00" });
  addTimesheet(db, { id: "tB", technician_id: null, worker_name: "Sam Contractor", dispatch: "jB", date: DAY, breakdown: hours(4), start_time: "11:00", end_time: "15:00" });
  approved(db, "WS-A", ["tA"], hours(3), byName);
  approved(db, "WS-B", ["tB"], hours(4), byName);
  const payroll = computeTechnicianPayroll(db, MONTH);
  assert.equal(payroll.employees[0].total_hours, 3);
  assert.equal(payroll.employees[0].export_ready, false);
  assert.match(payroll.warnings[0].message, /matched by name only/);
});

test("two workers on the same two jobs are never mixed", () => {
  const db = baseDb();
  timesheet(db, "tA", "jA", hours(3), "07:00", "10:00");
  addTimesheet(db, { id: "tO", technician_id: "u_tech2", dispatch: "jB", date: DAY, breakdown: hours(6), start_time: "07:00", end_time: "13:00" });
  approved(db, "WS-A", ["tA"], hours(3));
  approved(db, "WS-O", ["tO"], hours(6), { technician_id: "u_tech2", name: "Test Worker Two" });
  const { employees, warnings } = computeTechnicianPayroll(db, MONTH);
  assert.deepEqual(employees.map((e) => [e.technician_id, e.total_hours]), [["u_tech1", 3], ["u_tech2", 6]]);
  assert.deepEqual(warnings, []);
});
