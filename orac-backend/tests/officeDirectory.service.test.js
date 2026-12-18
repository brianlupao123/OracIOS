import test from "node:test";
import assert from "node:assert/strict";
import { isIsoDate, harareToday, shiftDay, overlaps } from "../src/modules/office-directory/model.js";
import { readOfficeDirectory, isOfficeMember } from "../src/modules/office-directory/directoryReader.js";
import * as dir from "../src/modules/office-directory/directoryService.js";
import * as emp from "../src/modules/office-directory/employmentService.js";
import { previewOfficeImport } from "../src/modules/office-directory/importService.js";
import { FICTIONAL_OFFICE_ROWS } from "../src/modules/office-directory/fixtures/fictionalOffices.js";
import { makeDb, makeStore, fictionalUser } from "../src/modules/office-directory/fixtures/testKit.js";

const TODAY = harareToday();
function setup() {
  const store = makeStore();
  const admin = fictionalUser("u_admin", "Fictional Admin", "Admin", "260001");
  const a = fictionalUser("u_a", "Fictional Person A", "Finance", "260002");
  const b = fictionalUser("u_b", "Fictional Person B", "Finance", "260003");
  const client = fictionalUser("u_c", "Fictional Client", "Client Viewer", null);
  const db = makeDb([admin, a, b, client]);
  const ctx = { db, actor: admin, today: TODAY, nowIso: new Date().toISOString(), newId: store.id, normaliseStaffId: (r) => String(r).replace(/[\s-]/g, ""), isStaffEligible: () => true };
  return { db, ctx, a, b, client };
}

test("ISO dates are real calendar dates and Harare 'today' is date-only", () => {
  assert.ok(isIsoDate("2026-02-28"));
  assert.ok(!isIsoDate("2026-02-30"));
  assert.ok(!isIsoDate("28/02/2026"));
  assert.match(TODAY, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(shiftDay("2026-03-01", -1), "2026-02-28");
  assert.ok(overlaps({ starts_on: "2026-01-01", ends_on: null }, { starts_on: "2030-01-01", ends_on: null }));
  assert.ok(!overlaps({ starts_on: "2026-01-01", ends_on: "2026-01-31" }, { starts_on: "2026-02-01", ends_on: null }));
});

test("offices: duplicate names (any case/spacing) and codes are refused; archived ones say restore", () => {
  const { ctx } = setup();
  assert.ok(dir.createOffice(ctx, { name: "FICTIONAL Office One", code: "fx-1" }).ok);
  assert.equal(dir.createOffice(ctx, { name: "  fictional   office one " }).code, "OFFICE_DUPLICATE");
  assert.equal(dir.createOffice(ctx, { name: "Other", code: "FX-1" }).code, "OFFICE_DUPLICATE");
  dir.setOfficeActive(ctx, ctx.db.offices[0].id, false);
  assert.match(dir.createOffice(ctx, { name: "FICTIONAL Office One" }).message, /Restore it/);
  assert.equal(dir.createOffice(ctx, { name: "" }).status, 400);
});

test("appointments: dated, overlap refused, started appointment's start is part of the record", () => {
  const { ctx, a } = setup();
  const office = dir.createOffice(ctx, { name: "FICTIONAL Office" }).value;
  const first = dir.createAppointment(ctx, { office_id: office.id, user_id: a.id, starts_on: "2024-01-01" });
  assert.ok(first.ok);
  assert.match(first.warnings[0], /No employment record/);
  assert.equal(dir.createAppointment(ctx, { office_id: office.id, staff_id: "260002", starts_on: "2025-01-01" }).code, "APPOINTMENT_OVERLAP");
  assert.equal(dir.createAppointment(ctx, { office_id: office.id, user_id: a.id, starts_on: "2024-02-30" }).code, "INVALID_DATE");
  assert.equal(dir.updateAppointment(ctx, first.value.id, { starts_on: "2023-01-01" }).code, "APPOINTMENT_STARTED");
  assert.equal(dir.createAppointment(ctx, { office_id: office.id, user_id: "nobody", starts_on: "2024-01-01" }).status, 404);
});

test("a Client Viewer account is never appointed", () => {
  const { ctx, client } = setup();
  const office = dir.createOffice(ctx, { name: "FICTIONAL Office" }).value;
  assert.equal(dir.createAppointment(ctx, { office_id: office.id, user_id: client.id, starts_on: "2024-01-01" }).code, "STAFF_NOT_ELIGIBLE");
});

test("succession end-dates the predecessor, links the successor and keeps the old record", () => {
  const { ctx, db, a, b } = setup();
  const office = dir.createOffice(ctx, { name: "FICTIONAL Office" }).value;
  const first = dir.createAppointment(ctx, { office_id: office.id, user_id: a.id, starts_on: "2024-01-01", title: "Fictional duty" }).value;
  const result = dir.succeedAppointment(ctx, first.id, { staff_id: "260003", starts_on: TODAY });
  assert.ok(result.ok);
  assert.equal(result.value.predecessor.ends_on, shiftDay(TODAY, -1));
  assert.equal(result.value.successor.predecessor_id, first.id);
  assert.equal(result.value.successor.title, "Fictional duty");
  assert.ok(!isOfficeMember(db, a.id, office.id, TODAY));
  assert.ok(isOfficeMember(db, b.id, office.id, TODAY));
  assert.ok(isOfficeMember(db, a.id, office.id, shiftDay(TODAY, -1)));
  assert.equal(dir.succeedAppointment(ctx, first.id, { user_id: a.id, starts_on: shiftDay(TODAY, 5) }).code, "SAME_PERSON");
});

test("future appointment archived = cancelled; started one is end-dated, never deleted", () => {
  const { ctx, db, a, b } = setup();
  const office = dir.createOffice(ctx, { name: "FICTIONAL Office" }).value;
  const future = dir.createAppointment(ctx, { office_id: office.id, user_id: a.id, starts_on: shiftDay(TODAY, 10) }).value;
  const started = dir.createAppointment(ctx, { office_id: office.id, user_id: b.id, starts_on: "2024-01-01" }).value;
  assert.ok(dir.archiveAppointment(ctx, future.id).value.cancelled);
  assert.equal(dir.archiveAppointment(ctx, started.id).value.ends_on, TODAY);
  const read = readOfficeDirectory(db);
  assert.equal(read.appointments.length, 1);
  assert.equal(read.appointments[0].ends_on, TODAY);
});

test("readOfficeDirectory returns exactly the shared contract and no personal HR value", () => {
  const { ctx, db, a } = setup();
  assert.deepEqual(readOfficeDirectory({}), { offices: [], appointments: [], employment: [] });
  const office = dir.createOffice(ctx, { name: "FICTIONAL Office" }).value;
  dir.createAppointment(ctx, { office_id: office.id, user_id: a.id, starts_on: "2024-01-01" });
  assert.ok(emp.createEmployment(ctx, { user_id: a.id, starts_on: "2023-01-01", status: "active", employment_type: "permanent", hr_note: "FICTIONAL private note" }).ok);
  const read = readOfficeDirectory(db);
  assert.deepEqual(Object.keys(read.offices[0]).sort(), ["active", "id", "name"]);
  assert.deepEqual(Object.keys(read.appointments[0]).sort(), ["ends_on", "id", "office_id", "starts_on", "user_id"]);
  assert.deepEqual(Object.keys(read.employment[0]).sort(), ["ends_on", "starts_on", "status", "user_id"]);
  const open = JSON.stringify(dir.directoryList(db, { today: TODAY }));
  assert.ok(!JSON.stringify(read).includes("FICTIONAL private note") && !open.includes("FICTIONAL private note") && !open.includes("permanent"));
});

test("employment: ended/suspended removes office access; no overlap; ended needs an end date; audit hides values", () => {
  const { ctx, db, a } = setup();
  const office = dir.createOffice(ctx, { name: "FICTIONAL Office" }).value;
  dir.createAppointment(ctx, { office_id: office.id, user_id: a.id, starts_on: "2024-01-01" });
  const rec = emp.createEmployment(ctx, { user_id: a.id, starts_on: "2023-01-01", status: "active" });
  assert.ok(isOfficeMember(db, a.id, office.id, TODAY));
  assert.equal(emp.createEmployment(ctx, { user_id: a.id, starts_on: "2025-01-01", status: "active" }).code, "EMPLOYMENT_OVERLAP");
  assert.equal(emp.updateEmployment(ctx, rec.value.id, { status: "ended" }).code, "END_DATE_REQUIRED");
  assert.ok(emp.updateEmployment(ctx, rec.value.id, { status: "suspended" }).ok);
  assert.ok(!isOfficeMember(db, a.id, office.id, TODAY));
  assert.ok(emp.updateEmployment(ctx, rec.value.id, { status: "on_leave" }).ok);
  assert.ok(isOfficeMember(db, a.id, office.id, TODAY));
  assert.ok(!JSON.stringify(emp.updateEmployment(ctx, rec.value.id, { hr_note: "FICTIONAL secret" }).audit[0]).includes("FICTIONAL secret"));
});

test("import preview flags duplicates, refuses placeholders in production, and writes nothing", () => {
  const { db } = setup();
  const preview = previewOfficeImport(db, [...FICTIONAL_OFFICE_ROWS, { name: "fictional placeholder office 01" }, { name: "" }]);
  assert.equal(preview.value.summary.create, 13);
  assert.equal(preview.value.summary.duplicate_in_file, 1);
  assert.equal(preview.value.summary.invalid, 1);
  assert.equal(preview.value.can_commit, false);
  assert.equal(db.offices, undefined);
  const prod = previewOfficeImport(db, FICTIONAL_OFFICE_ROWS, { production: true });
  assert.equal(prod.value.summary.invalid, 13);
  assert.equal(prod.value.can_commit, false);
});
