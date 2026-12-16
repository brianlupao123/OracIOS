// One Pastel employee code belongs to one person. A shared code is refused when an Admin saves it, and codes that
// were already shared stop the Pastel review file. Fictional data only.
import test from "node:test";
import assert from "node:assert/strict";
import { createUser, updateUser } from "../src/controllers/adminController.js";
import { exportTechnicianPayrollPastel } from "../src/controllers/reportsController.js";
import { computeTechnicianPayroll, sharedEmployeeCodes } from "../src/payroll.js";
import { makeDb, makeRes, req } from "./helpers/worksheetRegisterFixture.js";

const user = (db, id) => db.users.find((item) => item.id === id);
function save(db, id, body) {
  const res = makeRes();
  if (id) updateUser(req(db, "u_admin", body, { id }), res);
  else createUser(req(db, "u_admin", body), res);
  return res;
}
function withHours(db) {
  db.worksheet_registers.push({
    id: "reg_1", reference: "WS-1", status: "Approved", period: { start: "2026-12-01", end: "2026-12-31" },
    roster: [{ key: "a", technician_id: "u_tech1", display_name: "Test Worker One" }, { key: "b", technician_id: "u_tech2", display_name: "Test Worker Two" }],
    lines: [{ roster_key: "a", date: "2026-12-07", normal: 8, ot_15: 0, ot_20: 0 }, { roster_key: "b", date: "2026-12-07", normal: 5, ot_15: 0, ot_20: 0 }]
  });
  return db;
}

test("an Admin cannot give one employee code to two people", () => {
  const db = makeDb();
  assert.equal(save(db, "u_tech1", { employee_code: "E100" }).statusCode, 200);
  const audits = db.audit_logs.length;
  for (const employee_code of ["E100", " e100 "]) {
    const res = save(db, "u_tech2", { name: "Changed", employee_code });
    assert.deepEqual([res.statusCode, res.body.code], [409, "EMPLOYEE_CODE_IN_USE"]);
    assert.ok(res.body.message.includes(user(db, "u_tech1").name), "the Admin is told who holds the code");
  }
  assert.notEqual(user(db, "u_tech2").name, "Changed", "a refused request changes nothing");
  const people = db.users.length;
  assert.equal(save(db, null, { name: "New", email: "new@fx.test", role: "Technician", password: "Fictional-1234", employee_code: "E100" }).statusCode, 409);
  assert.deepEqual([db.users.length, db.audit_logs.length], [people, audits]);
  assert.equal(save(db, "u_tech1", { employee_code: "E100", name: "Same person" }).statusCode, 200, "keeping your own code");
  assert.equal(save(db, "u_tech2", { employee_code: null }).statusCode, 200, "two people may both have no code");
});

test("codes that were already shared do not block an unrelated edit, but they stop the Pastel file", () => {
  const db = withHours(makeDb());
  user(db, "u_tech1").employee_code = "E100";
  user(db, "u_tech2").employee_code = "e100";
  assert.deepEqual([...sharedEmployeeCodes(db.users)], ["E100"]);
  assert.equal(save(db, "u_tech2", { trade: "Welder", employee_code: "e100" }).statusCode, 200);

  const payroll = computeTechnicianPayroll(db, "2026-12");
  assert.ok(payroll.employees.every((e) => !e.export_ready && /on more than one staff record/.test(e.export_blockers[0])));
  const res = makeRes();
  exportTechnicianPayrollPastel({ ...req(db, "u_fin"), query: { month: "2026-12" } }, res);
  assert.deepEqual([res.statusCode, res.body.blocked.length], [422, 2]);

  assert.equal(save(db, "u_tech2", { employee_code: "E200" }).statusCode, 200);
  assert.ok(computeTechnicianPayroll(db, "2026-12").employees.every((e) => e.export_ready), "ready once corrected");
});
