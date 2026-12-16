// Finance must see and confirm the report's notes before the Pastel review file is downloaded.
// The confirmation belongs to one person and one version of the report, is saved in the existing
// audit entry, and never clears an unresolved worker, a missing code or a stale report.
// Fictional data only.
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PASTEL_HEADERS } from "../src/payroll.js";
import { getTechnicianPayrollReport, exportTechnicianPayrollPastel } from "../src/controllers/reportsController.js";
import apiRouter from "../src/router.js";
import { persistenceMiddleware } from "../src/persistenceMiddleware.js";
import { createStore } from "../src/store.js";
import { generateToken } from "../src/middleware/auth.js";
import { makeDb, makeRes, req, addTimesheet } from "./helpers/worksheetRegisterFixture.js";

const DAY = "2026-12-07";
const MONTH = "2026-12";
const NOTE = "MULTIPLE_JOBS_SAME_DATE";

function timesheet(db, id, dispatch, normal, start_time = "", end_time = "", technician_id = "u_tech1") {
  return addTimesheet(db, { id, technician_id, dispatch, date: DAY, breakdown: { normal, ot_15: 0, ot_20: 0 }, start_time, end_time });
}
function approved(db, reference, lines, { technician_id = "u_tech1", name = "Test Worker One" } = {}) {
  db.worksheet_registers.push({
    id: `reg_${reference}`, reference, status: "Approved", period: { start: "2026-12-01", end: "2026-12-31" },
    roster: [{ key: "k", technician_id, display_name: name }],
    lines: lines.map(({ normal, sources }) => ({ roster_key: "k", date: DAY, carry_over: false, normal, ot_15: 0, ot_20: 0, ...(sources ? { sources } : {}) }))
  });
}
const from = (...ids) => ids.map((record_id) => ({ source_type: "timesheet", record_id, row_index: 0 }));

function jobsDb() {
  const db = makeDb();
  db.users.find((u) => u.id === "u_tech1").employee_code = "260001";
  db.users.push({ id: "u_hr", role: "Human Resources", name: "HR One", is_active: true });
  db.dispatch_cards = [{ id: "jA", quotation_id: "q_test", dispatch_number: "JOB-A" }, { id: "jB", quotation_id: "q_test", dispatch_number: "JOB-B" }];
  return db;
}
// 3 h and 4 h on two Job Cards, already combined in ONE approved Worksheet.
function combinedDb({ timed = false } = {}) {
  const db = jobsDb();
  timesheet(db, "tA", "jA", 3, ...(timed ? ["07:00", "10:00"] : []));
  timesheet(db, "tB", "jB", 4, ...(timed ? ["11:00", "15:00"] : []));
  approved(db, "WS-BOTH", [{ normal: 7, sources: from("tA", "tB") }]);
  return db;
}

function call(handler, db, user, query = {}) {
  const res = makeRes();
  res.headers = {};
  res.header = (k, v) => { res.headers[k.toLowerCase()] = v; return res; };
  res.send = (b) => { res.body = b; return res; };
  handler({ ...req(db, user), query: { month: MONTH, ...query } }, res);
  return res;
}
const report = (db, user = "u_fin") => call(getTechnicianPayrollReport, db, user).body.data;
const download = (db, query = {}, user = "u_fin") => call(exportTechnicianPayrollPastel, db, user, query);
const exportsIn = (db) => db.audit_logs.filter((a) => a.action === "PASTEL_PAYROLL_EXPORT_GENERATED");
const confirm = (db, user = "u_fin") => ({ review_token: report(db, user).review_token, notes_confirmed: "1" });

test("one Worksheet covering two jobs without times: 7 hours, one day, a note, and a blank job number", () => {
  const db = combinedDb();
  const data = report(db);
  assert.equal(data.employees[0].total_hours, 7);
  assert.equal(data.employees[0].days_worked, 1);
  assert.deepEqual(data.warnings.map((w) => w.code), [NOTE]);
  assert.match(data.warnings[0].message, /different Job Cards in WS-BOTH\. The hours were added together \(7 hours\)/);

  const csv = download(db, confirm(db));
  assert.equal(csv.statusCode, 200);
  assert.deepEqual(csv.body.trim().split("\r\n"), [PASTEL_HEADERS.join(","), `260001,${DAY},NORMAL,7.00,`]);
  assert.equal(PASTEL_HEADERS.length, 5);
});

test("one Worksheet covering two jobs with times recorded needs no note", () => {
  const db = combinedDb({ timed: true });
  assert.deepEqual(report(db).warnings, []);
  assert.equal(download(db).statusCode, 200);
});

test("a direct download is refused until this person confirms the notes they were shown", () => {
  const db = combinedDb();
  const { review_token } = report(db);
  for (const [label, query] of [
    ["nothing sent", {}],
    ["report opened but not confirmed", { review_token }],
    ["confirmed without naming a report", { notes_confirmed: "1" }],
    ["other values are not a confirmation", { review_token, notes_confirmed: "true" }],
    ["repeated parameter is not a confirmation", { review_token, notes_confirmed: ["1", "1"] }]
  ]) {
    const res = download(db, query);
    assert.equal(res.statusCode, 409, label);
    assert.equal(res.body.code, "PAYROLL_NOTES_NOT_CONFIRMED", label);
    assert.deepEqual(res.body.warning_codes, [NOTE], label);
  }
  assert.equal(exportsIn(db).length, 0, "a refused download records no acknowledgement");
});

test("a confirmed download is audited against the person who confirmed, without naming workers", () => {
  const db = combinedDb();
  assert.equal(download(db, confirm(db)).statusCode, 200);
  const [entry] = exportsIn(db);
  assert.equal(entry.actor_id, "u_fin");
  assert.equal(entry.new_values.warning_count, 1);
  assert.deepEqual(entry.new_values.warning_codes, [NOTE]);
  assert.equal(entry.new_values.warnings_acknowledged_by, "u_fin");
  assert.equal(entry.new_values.accounting_posted, false);
  assert.equal(entry.new_values.designation, "REVIEW_NON_POSTING");
  assert.doesNotMatch(JSON.stringify(entry.new_values), /Test Worker|Job Cards in/);
});

test("one person's review never counts for another", () => {
  const db = combinedDb();
  const res = download(db, confirm(db, "u_admin"), "u_fin");
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, "PAYROLL_REVIEW_CHANGED");
  assert.equal(exportsIn(db).length, 0);
  assert.equal(download(db, confirm(db, "u_admin"), "u_admin").statusCode, 200);
  assert.equal(exportsIn(db)[0].new_values.warnings_acknowledged_by, "u_admin");
});

test("a report that changed after it was opened must be checked again, with or without notes", () => {
  for (const [label, change] of [
    ["more hours approved", (db) => { timesheet(db, "tC", "jA", 2, "07:00", "09:00", "u_tech2"); approved(db, "WS-C", [{ normal: 2, sources: from("tC") }], { technician_id: "u_tech2", name: "Test Worker Two" }); db.users.find((u) => u.id === "u_tech2").employee_code = "260002"; }],
    ["employee code corrected", (db) => { db.users.find((u) => u.id === "u_tech1").employee_code = "260009"; }]
  ]) {
    for (const timed of [false, true]) {
      const db = combinedDb({ timed });
      const opened = confirm(db);
      change(db);
      const res = download(db, opened);
      assert.equal(res.statusCode, 409, label);
      assert.equal(res.body.code, "PAYROLL_REVIEW_CHANGED", label);
      assert.equal(exportsIn(db).length, 0, label);
      assert.equal(download(db, confirm(db)).statusCode, 200, `${label}: works after checking again`);
    }
  }
});

test("confirming the notes never clears an unresolved worker or a missing code", () => {
  const missingCode = combinedDb();
  missingCode.users.find((u) => u.id === "u_tech1").employee_code = null;

  const unlinked = combinedDb();
  approved(unlinked, "WS-NAME", [{ normal: 4, sources: from("tB") }], { technician_id: null, name: "Sam Contractor" });

  for (const [label, db] of [["missing code", missingCode], ["unlinked worker", unlinked]]) {
    const res = download(db, confirm(db));
    assert.equal(res.statusCode, 422, label);
    assert.equal(res.body.blocked.length, 1, label);
    assert.equal(exportsIn(db).length, 0, label);
  }
});

test("with no notes, a direct download still works and no acknowledgement can be recorded", () => {
  for (const query of [{}, { notes_confirmed: "1" }]) {
    const db = combinedDb({ timed: true });
    assert.equal(download(db, query).statusCode, 200);
    const { new_values } = exportsIn(db)[0];
    assert.deepEqual([new_values.warning_count, new_values.warning_codes, new_values.warnings_acknowledged_by], [0, [], null]);
  }
});

test("export permission is unchanged: a valid review token does not let another role download", () => {
  const db = combinedDb();
  const fromManagement = confirm(db, "u_mgmt");
  assert.throws(() => download(db, fromManagement, "u_mgmt"), (e) => e.status === 403);
  for (const user of ["u_ops", "u_sales", "u_sup", "u_tech1", "u_client", "u_hr"]) {
    assert.throws(() => report(db, user), (e) => e.status === 403, user);
    assert.throws(() => download(db, confirm(db), user), (e) => e.status === 403, user);
  }
  assert.equal(exportsIn(db).length, 0);
});

test("downloading again gives the same file, its own audit entry, and changes no record", () => {
  const db = combinedDb();
  const query = confirm(db);
  const before = JSON.stringify([db.worksheet_registers, db.field_worksheets, db.users]);
  const first = download(db, query);
  const second = download(db, query);
  assert.equal(second.statusCode, 200);
  assert.equal(second.body, first.body);
  assert.equal(exportsIn(db).length, 2);
  assert.equal(exportsIn(db)[0].new_values.sha256, exportsIn(db)[1].new_values.sha256);
  assert.equal(JSON.stringify([db.worksheet_registers, db.field_worksheets, db.users]), before);
});

test("older Worksheets keep their hours, gain no false note and still download directly", () => {
  for (const [label, sources] of [
    ["daily time sheet rows", [{ source_type: "daily_timesheet", record_id: "dts_1", row_index: 0 }, { source_type: "daily_timesheet", record_id: "dts_1", row_index: 1 }]],
    ["first format, no source type", [{ dts_id: "dts_1", row_index: 0 }]],
    ["contractor log", [{ source_type: "contractor_log", record_id: "cls_1", row_index: 0 }]],
    ["no sources saved", undefined],
    ["Timesheet no longer on file", from("gone")]
  ]) {
    const db = jobsDb();
    approved(db, "WS-OLD", [{ normal: 8, sources }]);
    const data = report(db);
    assert.equal(data.employees[0].total_hours, 8, label);
    assert.deepEqual(data.warnings, [], label);
    assert.equal(download(db).statusCode, 200, label);
  }
});

// ---- real router, sign-in and saved file ----
test("HTTP[real router]: refused, confirmed and repeated downloads leave exactly the right saved audit entries", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "orac-payroll-notes-")), "db.json");
  const store = createStore(file);
  const { db, release } = await store.read();
  db.users.find((u) => u.id === "u_tech").employee_code = "260001";
  db.dispatch_cards.push({ id: "jA", quotation_id: "qX", dispatch_number: "JOB-A" }, { id: "jB", quotation_id: "qX", dispatch_number: "JOB-B" });
  addTimesheet(db, { id: "tA", technician_id: "u_tech", dispatch: "jA", date: DAY, breakdown: { normal: 3, ot_15: 0, ot_20: 0 } });
  addTimesheet(db, { id: "tB", technician_id: "u_tech", dispatch: "jB", date: DAY, breakdown: { normal: 4, ot_15: 0, ot_20: 0 } });
  db.worksheet_registers ||= [];
  approved(db, "WS-BOTH", [{ normal: 7, sources: from("tA", "tB") }], { technician_id: "u_tech" });
  await store.write(db, release);

  const app = express();
  app.use("/api", persistenceMiddleware(store));
  app.use("/api", apiRouter);
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ success: false, message: err.message }));
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const token = (id, role) => generateToken({ id, email: `${role}@fx.test`, role, is_active: true });
  const get = (path, id = "u_finance", role = "Finance") => fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${token(id, role)}` } });
  const saved = () => JSON.parse(readFileSync(file, "utf8")).audit_logs.filter((a) => a.action === "PASTEL_PAYROLL_EXPORT_GENERATED");
  const csv = `/exports/pastel-payroll.csv?month=${MONTH}`;
  try {
    assert.equal((await fetch(`${base}${csv}`)).status, 401);
    assert.equal((await get(csv)).status, 409);
    assert.equal((await get(csv, "u_management", "Management")).status, 403);

    const opened = (await (await get(`/reports/technician-payroll?month=${MONTH}`)).json()).data;
    assert.equal(opened.employees[0].total_hours, 7);
    assert.equal(opened.employees[0].daily, undefined);
    const reviewed = `${csv}&review_token=${opened.review_token}`;
    assert.equal((await get(reviewed)).status, 409);
    assert.equal((await get(`${reviewed}&notes_confirmed=1&notes_confirmed=1`)).status, 409);
    assert.equal((await get(`${reviewed}&notes_confirmed=1`, "u_admin", "Admin")).status, 409, "another person's review");
    assert.equal(saved().length, 0);

    for (const expected of [1, 2]) {
      const res = await get(`${reviewed}&notes_confirmed=1`);
      assert.equal(res.status, 200);
      assert.equal(await res.text(), `${PASTEL_HEADERS.join(",")}\r\n260001,${DAY},NORMAL,7.00,\r\n`);
      assert.equal(saved().length, expected);
    }
    const values = saved().map((a) => a.new_values);
    assert.ok(values.every((v) => v.warnings_acknowledged_by === "u_finance" && v.warning_codes.join() === NOTE && v.accounting_posted === false));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
