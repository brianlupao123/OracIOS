// Mine-site Supervisor kiosk (Brian, 14 Dec 2026): card QR or typed printed Staff ID, the Technician's private PIN,
// an assigned Job Card, a minimal "check worker" view, ONE draft Timesheet started at clock-in and its time window
// completed at clock-out. Real handlers, real event store, real PIN code, real permission table, and the same
// clock-event subscription router.js registers. Fictional data only.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { clockIn, clockOut, identifyKioskWorker } from "../src/attendance/clockController.js";
import { ClockActionSchema, KioskIdentifySchema } from "../src/attendance/schemas.js";
import { onClockEvent } from "../src/attendance/clockEventHooks.js";
import { kioskTimesheetClockHook, OVERNIGHT_NOTE, OUT_OF_ORDER_NOTE, KIOSK_DRAFT_ORIGIN, splitSessionsNote, startKioskDraft, completeKioskDraft } from "../src/kioskTimesheetDraft.js";
import { snapshotStaffCard, staffCardAssetsForWrite, findStaffCardAssets } from "../src/staffCardAssets.js";
import { createPinCredential } from "../src/attendance/pin.js";
import { submitWorksheet, updateWorksheet } from "../src/controllers/dispatchController.js";
import { classifyTimesheet } from "../src/timesheetModel.js";

const unsubscribe = onClockEvent(kioskTimesheetClockHook);
const H = 3600000;
const T0 = Date.parse("2026-12-14T05:00:00.000Z"); // 07:00 in Harare
const PIN = { tech: "482915", legacy: "730184", other: "591736" };

async function world() {
  const db = {
    users: [
      { id: "u_tech", name: "Fictional Tech One", role: "Technician", trade: "Fitter", worker_ref: "260001", is_active: true,
        email: "tech.one@example.invalid", national_id: "FICT-NID-0001", phone_number: "+000-0000-0001", employee_code: "FICT-EMP-1",
        payment_details: { bank_name: "Fictional Bank", account_number: "FICT-ACC-1" } },
      { id: "u_tech_legacy", name: "Fictional Tech Legacy", role: "Technician", trade: "Welder", worker_ref: "ORW-ABCDEF", is_active: true },
      { id: "u_tech_other", name: "Fictional Tech Other", role: "Technician", trade: "Rigger", worker_ref: "260003", is_active: true },
      { id: "u_supervisor", name: "Fictional Supervisor", role: "Supervisor", worker_ref: "260004", is_active: true },
      { id: "u_sup_other", name: "Fictional Other Supervisor", role: "Supervisor", worker_ref: "260005", is_active: true }
    ],
    dispatch_cards: [
      { id: "job_mine", dispatch_number: "FX-JOB-9001", status: "active", mine_site: "FICTIONAL MINE A", scheduled_start: "2026-12-14T05:00:00.000Z",
        assigned_technician_ids: ["u_tech", "u_tech_legacy"], assigned_supervisor_id: "u_supervisor" },
      { id: "job_other", dispatch_number: "FX-JOB-9002", status: "active", assigned_technician_ids: ["u_tech_other"], assigned_supervisor_id: "u_sup_other" }
    ],
    invoices: [], attendance_events: [], audit_logs: [], field_worksheets: [], attendance_badges: [],
    mine_site_inductions: [{ technician_id: "u_tech", mine_site: "FICTIONAL MINE A", medical_fit_to_work_pass: true, expiry_date: "2027-06-30", induction_card_number: "FICT-IND-1" }],
    attendance_pin_credentials: [
      await createPinCredential("u_tech", PIN.tech, "x", "u_tech"),
      await createPinCredential("u_tech_legacy", PIN.legacy, "x", "u_tech_legacy"),
      await createPinCredential("u_tech_other", PIN.other, "x", "u_tech_other")
    ]
  };
  for (const id of ["u_tech", "u_tech_legacy", "u_tech_other"]) {
    const card = staffCardAssetsForWrite(db, id);
    card.attendance_enabled = true;
    card.photo_data_url = "data:image/png;base64,RklDVElPTkFM";
    snapshotStaffCard(db, id, T0 - 24 * H);
  }
  return { db, qr: (id) => findStaffCardAssets(db, id).issued.code, pinRow: (id) => db.attendance_pin_credentials.find((row) => row.technician_id === id) };
}

let ids = 0;
function call(handler, db, userId, body, { at = T0, clientEventId } = {}) {
  const res = { code: 200, headers: {}, body: null,
    status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, set(k, v) { this.headers[k] = v; return this; } };
  const withEvent = handler === identifyKioskWorker ? body : { client_event_id: clientEventId || randomUUID(), ...body };
  const req = { db, params: {}, user: { id: userId, role: db.users.find((u) => u.id === userId)?.role, is_active: true },
    body: withEvent, nowMs: () => at,
    store: { id: (prefix) => `${prefix}_test_${++ids}`,
      audit: (d, actor, type, id, action, o, n) => d.audit_logs.push({ actor_id: actor?.id, entity_type: type, entity_id: id, action, new_values: n }) } };
  return Promise.resolve(handler(req, res)).then(() => ({ req, status: res.code, body: res.body }), (error) => ({ req, status: error.status, thrown: error.message }));
}
const sheets = (db) => db.field_worksheets;

test.beforeEach(() => { process.env.ORAC_ATTENDANCE_ENABLED = "enabled"; });
test.after(() => { delete process.env.ORAC_ATTENDANCE_ENABLED; unsubscribe(); });

test("card QR path: kiosk clock-in starts ONE draft Timesheet; clock-out completes its recorded window (site time)", async () => {
  const { db, qr } = await world();
  const inn = await call(clockIn, db, "u_supervisor", { badge_token: qr("u_tech"), pin: PIN.tech, dispatch_card_id: "job_mine" });
  assert.equal(inn.status, 201);
  assert.equal(inn.body.data.event.capture_channel, "shared_kiosk");
  assert.deepEqual(inn.body.data.timesheet_draft, { id: sheets(db)[0].id, status: "Draft", work_date: "2026-12-14", dispatch_card_id: "job_mine",
    start_time: null, end_time: null, clock_in_time: "07:00", clock_out_time: null, sessions: [{ clock_in_time: "07:00", clock_out_time: null }],
    split: false, times_note: null, outcome: "created" });
  assert.deepEqual(inn.body.data.induction, { status: "PASSED", message: "Induction and medical clearance are current for this site." });
  const sheet = sheets(db)[0];
  assert.equal(sheets(db).length, 1);
  assert.deepEqual([sheet.technician_id, sheet.created_by, sheet.created_from, sheet.status, sheet.timesheet_version, sheet.hours],
    ["u_tech", "u_supervisor", KIOSK_DRAFT_ORIGIN, "Draft", 2, 0]);
  assert.deepEqual(sheet.hours_breakdown, { normal: 0, ot_15: 0, ot_20: 0 }, "hours are never filled from clock events");
  assert.deepEqual(sheet.attendance_evidence_ids, [db.attendance_events[0].id]);
  assert.equal(sheet.server_checks.flags.find((flag) => flag.code === "HOURS_NOT_ENTERED")?.severity, "blocking");
  assert.equal(sheet.approved_by, null); assert.equal(sheet.submitted_at, null);

  const out = await call(clockOut, db, "u_supervisor", { badge_token: qr("u_tech"), pin: PIN.tech, dispatch_card_id: "job_mine" }, { at: T0 + 9 * H });
  assert.equal(out.status, 201);
  assert.deepEqual([out.body.data.timesheet_draft.outcome, out.body.data.timesheet_draft.id], ["completed", sheet.id]);
  assert.deepEqual([sheet.start_time, sheet.end_time, sheet.attendance_window.times_set], ["07:00", "16:00", true]);
  assert.deepEqual(sheet.attendance_evidence_ids, db.attendance_events.map((event) => event.id));
  assert.deepEqual(sheet.hours_breakdown, { normal: 0, ot_15: 0, ot_20: 0 }, "Normal / 1.5 / 2.0 stay for the reviewer");
  assert.equal(sheet.status, "Draft", "clock-out never submits or approves");
  assert.equal(out.body.data.timesheet_context, undefined);
  assert.deepEqual(db.audit_logs.filter((row) => row.entity_type === "field_worksheet").map((row) => row.action),
    ["WORKSHEET_CREATED_FROM_ATTENDANCE", "WORKSHEET_ATTENDANCE_WINDOW_COMPLETED"]);
});

test("typed printed Staff ID path (QR unreadable): same PIN, same Job Card rule, same single draft", async () => {
  const { db, qr } = await world();
  const inn = await call(clockIn, db, "u_supervisor", { staff_id: " 260 001 ", pin: PIN.tech, dispatch_card_id: "job_mine" });
  assert.equal(inn.status, 201);
  assert.ok(db.attendance_events[0].badge_id.startsWith("staff-id-"), "the typed ID is stored as a one-way credential id");
  assert.equal(inn.body.data.timesheet_draft.outcome, "created");
  // Mixed paths on one shift: clock out by scanning the card.
  const out = await call(clockOut, db, "u_supervisor", { badge_token: qr("u_tech"), pin: PIN.tech, dispatch_card_id: "job_mine" }, { at: T0 + 8 * H });
  assert.equal(out.body.data.timesheet_draft.outcome, "completed");
  assert.equal(sheets(db).length, 1);
  // A legacy ORW- reference typed in any case still works.
  const legacy = await call(clockIn, db, "u_supervisor", { staff_id: "orw-abcdef", pin: PIN.legacy, dispatch_card_id: "job_mine" });
  assert.equal(legacy.status, 201);
  assert.equal(sheets(db).length, 2, "one draft per worker");
});

test("exactly one of card code or typed Staff ID; a typed Staff ID is kiosk-only and never spends a PIN attempt", async () => {
  const base = { pin: "482915", client_event_id: randomUUID() };
  assert.equal(ClockActionSchema.safeParse({ ...base }).success, false);
  assert.equal(ClockActionSchema.safeParse({ ...base, badge_token: "SID1-00", staff_id: "260001" }).success, false);
  assert.equal(ClockActionSchema.safeParse({ ...base, staff_id: "260001" }).success, true);
  assert.equal(KioskIdentifySchema.safeParse({ staff_id: "260001" }).success, false, "identify needs the Job Card");
  assert.equal(KioskIdentifySchema.safeParse({ staff_id: "260001", dispatch_card_id: "job_mine", pin: "482915" }).data.pin, undefined, "identify never carries a PIN");

  const { db, pinRow } = await world();
  const own = await call(clockIn, db, "u_tech", { staff_id: "260001", pin: "000001", dispatch_card_id: "job_mine" });
  assert.deepEqual([own.status, own.body.code], [400, "ATTENDANCE_TYPED_ID_KIOSK_ONLY"]);
  assert.deepEqual([pinRow("u_tech").failed_attempts, db.attendance_events.length, sheets(db).length], [0, 0, 0]);
});

test("wrong PIN on either path is refused uniformly, counted toward the lock, and records nothing", async () => {
  const { db, qr, pinRow } = await world();
  const typed = await call(clockIn, db, "u_supervisor", { staff_id: "260001", pin: "000001", dispatch_card_id: "job_mine" });
  const scanned = await call(clockIn, db, "u_supervisor", { badge_token: qr("u_tech"), pin: "000001", dispatch_card_id: "job_mine" });
  const unknown = await call(clockIn, db, "u_supervisor", { staff_id: "269999", pin: PIN.tech, dispatch_card_id: "job_mine" });
  for (const r of [typed, scanned, unknown]) assert.deepEqual([r.status, r.body.code, r.body.message], [403, "ATTENDANCE_CREDENTIALS_INVALID", "Badge or PIN not accepted."]);
  assert.deepEqual([typed.req.persistOnFailure, scanned.req.persistOnFailure, unknown.req.persistOnFailure], [true, true, undefined]);
  assert.equal(pinRow("u_tech").failed_attempts, 2, "both paths share the one PIN counter and lock");
  assert.equal(typed.body.attempts_remaining, undefined, "never says which half was wrong");
  assert.deepEqual([db.attendance_events.length, sheets(db).length], [0, 0]);
});

test("a typed Staff ID only works while the worker holds a current attendance card and an active account", async () => {
  const { db, qr } = await world();
  const card = findStaffCardAssets(db, "u_tech");
  const oldCode = qr("u_tech");
  snapshotStaffCard(db, "u_tech", T0); // reissue: the old printed QR stops, the Staff ID number carries on
  assert.equal((await call(clockIn, db, "u_supervisor", { badge_token: oldCode, pin: PIN.tech, dispatch_card_id: "job_mine" })).body.code, "ATTENDANCE_CREDENTIALS_INVALID");
  assert.equal((await call(clockIn, db, "u_supervisor", { staff_id: "260001", pin: PIN.tech, dispatch_card_id: "job_mine" })).status, 201);

  const { db: db2 } = await world();
  findStaffCardAssets(db2, "u_tech").issued.attendance_expires_at = new Date(T0 - 1000).toISOString();
  assert.equal((await call(clockIn, db2, "u_supervisor", { staff_id: "260001", pin: PIN.tech, dispatch_card_id: "job_mine" })).body.code, "ATTENDANCE_CREDENTIALS_INVALID");
  const { db: db3 } = await world();
  db3.users.find((u) => u.id === "u_tech").is_active = false;
  assert.equal((await call(clockIn, db3, "u_supervisor", { staff_id: "260001", pin: PIN.tech, dispatch_card_id: "job_mine" })).body.code, "ATTENDANCE_CREDENTIALS_INVALID");
  assert.ok(card.superseded_codes.includes(oldCode));
});

test("unauthorized Job Card: refused before the PIN is tried, so no attempt is spent, and nothing is recorded", async () => {
  const { db, qr, pinRow } = await world();
  const cases = [
    ["u_sup_other", { staff_id: "260001", dispatch_card_id: "job_mine" }, 403, "ATTENDANCE_SUPERVISOR_NOT_ASSIGNED"],
    ["u_supervisor", { badge_token: qr("u_tech_other"), dispatch_card_id: "job_mine" }, 403, "ATTENDANCE_NOT_ON_DISPATCH_ROSTER"],
    ["u_supervisor", { staff_id: "260003", dispatch_card_id: "job_mine" }, 403, "ATTENDANCE_NOT_ON_DISPATCH_ROSTER"],
    ["u_supervisor", { staff_id: "260001", dispatch_card_id: "job_unknown" }, 400, "ATTENDANCE_DISPATCH_UNKNOWN"],
    ["u_supervisor", { staff_id: "260001" }, 400, "ATTENDANCE_JOB_CARD_REQUIRED"]
  ];
  for (const [actor, body, status, code] of cases) {
    const r = await call(clockIn, db, actor, { ...body, pin: "000001" });
    assert.deepEqual([r.status, r.body.code], [status, code], `${actor} ${JSON.stringify(body)}`);
    assert.equal(r.req.persistOnFailure, undefined, "an out-of-scope wrong PIN is refused before verification, so nothing is saved");
  }
  for (const action of [clockIn, clockOut]) {
    assert.equal((await call(action, db, "u_supervisor", { badge_token: qr("u_tech_other"), pin: "000001", dispatch_card_id: "job_mine" })).body.code, "ATTENDANCE_NOT_ON_DISPATCH_ROSTER");
  }
  db.invoices.push({ id: "inv_fict", dispatch_card_id: "job_mine", status: "Issued" });
  assert.equal((await call(clockIn, db, "u_supervisor", { staff_id: "260001", pin: PIN.tech, dispatch_card_id: "job_mine" })).body.code, "ATTENDANCE_DISPATCH_INACTIVE");
  assert.deepEqual([pinRow("u_tech").failed_attempts, pinRow("u_tech_other").failed_attempts], [0, 0]);
  assert.deepEqual([db.attendance_events.length, sheets(db).length], [0, 0]);
});

test("repeated scans never create a second draft: retry, double scan, and a second shift on the same day", async () => {
  const { db, qr } = await world();
  const body = { badge_token: qr("u_tech"), pin: PIN.tech, dispatch_card_id: "job_mine" };
  const clientEventId = randomUUID();
  const first = await call(clockIn, db, "u_supervisor", body, { clientEventId });
  const retry = await call(clockIn, db, "u_supervisor", body, { clientEventId, at: T0 + 30000 });
  assert.deepEqual([retry.status, retry.body.data.replayed, retry.body.data.timesheet_draft.outcome, retry.body.data.timesheet_draft.id],
    [200, true, "unchanged", first.body.data.timesheet_draft.id]);
  const doubleScan = await call(clockIn, db, "u_supervisor", { ...body, staff_id: undefined }, { at: T0 + 60000 });
  assert.deepEqual([doubleScan.status, doubleScan.body.code], [409, "ATTENDANCE_ALREADY_CLOCKED_IN"]);
  await call(clockOut, db, "u_supervisor", body, { at: T0 + 5 * H });
  const again = await call(clockIn, db, "u_supervisor", { staff_id: "260001", pin: PIN.tech, dispatch_card_id: "job_mine" }, { at: T0 + 6 * H });
  assert.deepEqual([again.body.data.timesheet_draft.outcome, again.body.data.timesheet_draft.id], ["linked", first.body.data.timesheet_draft.id]);
  const lastOut = await call(clockOut, db, "u_supervisor", body, { at: T0 + 10 * H });
  const sheet = sheets(db)[0];
  assert.equal(sheets(db).length, 1);
  assert.deepEqual(sheet.attendance_window.sessions.map((x) => [x.clock_in_time, x.clock_out_time]), [["07:00", "12:00"], ["13:00", "17:00"]]);
  assert.deepEqual([sheet.start_time, sheet.end_time], [null, null], "the untouched 07:00-12:00 fill is removed; a 07:00-17:00 window is never invented");
  assert.equal(lastOut.body.data.timesheet_draft.times_note, splitSessionsNote(sheet.attendance_window.sessions));
  assert.deepEqual([lastOut.body.data.timesheet_draft.clock_in_time, lastOut.body.data.timesheet_draft.clock_out_time, lastOut.body.data.timesheet_draft.split], ["13:00", "17:00", true]);
  assert.equal(sheet.attendance_evidence_ids.length, 4);
});

test("the same draft is found again after the store is saved and reloaded", async () => {
  const { db, qr } = await world();
  const inn = await call(clockIn, db, "u_supervisor", { staff_id: "260001", pin: PIN.tech, dispatch_card_id: "job_mine" });
  const reloaded = JSON.parse(JSON.stringify(db)); // what the store writes and reads back
  const out = await call(clockOut, reloaded, "u_supervisor", { badge_token: qr("u_tech"), pin: PIN.tech, dispatch_card_id: "job_mine" }, { at: T0 + 9 * H });
  assert.deepEqual([out.body.data.timesheet_draft.id, out.body.data.timesheet_draft.outcome, reloaded.field_worksheets.length],
    [inn.body.data.timesheet_draft.id, "completed", 1]);
});

test("an overnight shift is not guessed: times stay empty with a note for the reviewer", async () => {
  const { db, qr } = await world();
  const night = Date.parse("2026-12-14T19:00:00.000Z"); // 21:00 Harare
  await call(clockIn, db, "u_supervisor", { badge_token: qr("u_tech"), pin: PIN.tech, dispatch_card_id: "job_mine" }, { at: night });
  const out = await call(clockOut, db, "u_supervisor", { badge_token: qr("u_tech"), pin: PIN.tech, dispatch_card_id: "job_mine" }, { at: night + 9 * H });
  const sheet = sheets(db)[0];
  assert.deepEqual([sheet.work_date, sheet.start_time, sheet.end_time, sheet.attendance_window.times_set], ["2026-12-14", null, null, false]);
  assert.equal(out.body.data.timesheet_draft.times_note, OVERNIGHT_NOTE);
  assert.equal(sheet.attendance_window.sessions[0].clock_out_time, "06:00", "the raw clock-out is kept for the reviewer");
  assert.deepEqual([sheet.attendance_window.sessions[0].usable, sheet.hours_breakdown], [false, { normal: 0, ot_15: 0, ot_20: 0 }]);
});

test("a Timesheet already past Draft is never changed by a clock-in, and no second one is made", async () => {
  const { db, qr } = await world();
  const submitted = { id: "ws_fict_submitted", dispatch_card_id: "job_mine", technician_id: "u_tech", work_date: "2026-12-14", timesheet_version: 2,
    status: "Submitted", hours_breakdown: { normal: 8, ot_15: 0, ot_20: 0 }, hours: 8, attendance_evidence_ids: [] };
  db.field_worksheets.push(submitted);
  const before = JSON.stringify(submitted);
  const inn = await call(clockIn, db, "u_supervisor", { badge_token: qr("u_tech"), pin: PIN.tech, dispatch_card_id: "job_mine" });
  assert.equal(inn.status, 201, "attendance evidence is still recorded");
  assert.deepEqual([inn.body.data.timesheet_draft.outcome, sheets(db).length, JSON.stringify(submitted)], ["locked", 1, before]);
});

test("the existing review chain is kept: a zero-hour draft cannot be submitted, then the worker sign-off gate still applies", async () => {
  const { db } = await world();
  await call(clockIn, db, "u_supervisor", { staff_id: "260001", pin: PIN.tech, dispatch_card_id: "job_mine" });
  const sheet = sheets(db)[0];
  const submit = async () => {
    const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    await submitWorksheet({ db, params: { id: sheet.id }, body: {}, user: { id: "u_supervisor" }, store: { audit: () => {} } }, res);
    return res;
  };
  const zero = await submit();
  assert.deepEqual([zero.code, zero.body.code], [400, "HOURS_NOT_ENTERED"]);
  sheet.hours_breakdown = { normal: 8, ot_15: 1, ot_20: 0 };
  const unsigned = await submit();
  assert.deepEqual([unsigned.code, unsigned.body.code, sheet.status], [400, "SIGNOFF_INCOMPLETE", "Draft"]);
  assert.equal(classifyTimesheet({ ...sheet, hours_breakdown: { normal: 0, ot_15: 0, ot_20: 0 } }).flags.some((f) => f.code === "HOURS_NOT_ENTERED"), true);
});

test("own phone: a clock-out after a kiosk clock-in completes the same draft and offers no second Timesheet; own-phone clock-in makes no draft", async () => {
  const { db, qr } = await world();
  await call(clockIn, db, "u_supervisor", { badge_token: qr("u_tech"), pin: PIN.tech, dispatch_card_id: "job_mine" });
  const own = await call(clockOut, db, "u_tech", { badge_token: qr("u_tech"), pin: PIN.tech, dispatch_card_id: "job_mine" }, { at: T0 + 8 * H });
  assert.deepEqual([own.status, own.body.data.event.capture_channel, own.body.data.timesheet_draft.outcome, own.body.data.timesheet_context],
    [201, "self_phone", "completed", undefined]);

  const { db: db2, qr: qr2 } = await world();
  await call(clockIn, db2, "u_tech", { badge_token: qr2("u_tech"), pin: PIN.tech, dispatch_card_id: "job_mine" });
  assert.equal(sheets(db2).length, 0, "the Technician's own clock-in stays evidence only");
  const out2 = await call(clockOut, db2, "u_tech", { badge_token: qr2("u_tech"), pin: PIN.tech, dispatch_card_id: "job_mine" }, { at: T0 + 8 * H });
  assert.equal(out2.body.data.timesheet_context.dispatch_card_id, "job_mine", "the existing own-phone prefill is unchanged");
});

test("check worker (identify): only name, photo, trade, Staff ID, Job Card and induction; read-only; uniform refusal", async () => {
  const { db, qr, pinRow } = await world();
  const before = JSON.stringify(db);
  const r = await call(identifyKioskWorker, db, "u_supervisor", { staff_id: "260001", dispatch_card_id: "job_mine" });
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body.data).sort(), ["clock_state", "entry_method", "induction", "job_card", "technician"]);
  assert.deepEqual(r.body.data.technician, { name: "Fictional Tech One", trade: "Fitter", staff_id: "260001", photo_data_url: "data:image/png;base64,RklDVElPTkFM" });
  assert.deepEqual(r.body.data.job_card, { id: "job_mine", number: "FX-JOB-9001", site: "FICTIONAL MINE A" });
  assert.deepEqual([r.body.data.induction.status, r.body.data.induction.clock_action, r.body.data.clock_state, r.body.data.entry_method], ["PASSED", "allowed", "out", "typed_staff_id"]);
  assert.doesNotMatch(JSON.stringify(r.body), /example\.invalid|FICT-NID|FICT-ACC|FICT-EMP|0000-0001|Fictional Bank|u_tech/);
  const scanned = await call(identifyKioskWorker, db, "u_supervisor", { badge_token: qr("u_tech_legacy"), dispatch_card_id: "job_mine" });
  assert.deepEqual([scanned.body.data.technician.staff_id, scanned.body.data.induction.status, scanned.body.data.entry_method], ["ORW-ABCDEF", "EXCEPTION", "scanned_card"]);
  assert.match(scanned.body.data.induction.message, /^Induction exception: No induction is on file for this site\. Clocking is still recorded/);

  const notOnJob = await call(identifyKioskWorker, db, "u_supervisor", { staff_id: "260003", dispatch_card_id: "job_mine" });
  const unknown = await call(identifyKioskWorker, db, "u_supervisor", { staff_id: "269999", dispatch_card_id: "job_mine" });
  assert.deepEqual([notOnJob.status, notOnJob.body], [404, unknown.body], "not on this Job Card looks exactly like unknown");
  assert.equal((await call(identifyKioskWorker, db, "u_sup_other", { staff_id: "260001", dispatch_card_id: "job_mine" })).body.code, "ATTENDANCE_SUPERVISOR_NOT_ASSIGNED");
  assert.equal((await call(identifyKioskWorker, db, "u_tech", { staff_id: "260001", dispatch_card_id: "job_mine" })).body.code, "ATTENDANCE_KIOSK_ONLY");
  assert.equal(JSON.stringify(db), before, "identify writes nothing");
  assert.equal(pinRow("u_tech").failed_attempts, 0);
});

test("wiring: router.js subscribes the draft Timesheet to clock events; attendance code still imports no Timesheet code", () => {
  const router = readFileSync(new URL("../src/router.js", import.meta.url), "utf8");
  assert.ok(router.indexOf("onClockEvent(kioskTimesheetClockHook)") > 0);
  assert.ok(router.indexOf("onClockEvent(kioskTimesheetClockHook)") < router.indexOf("router.use(attendanceRoutes)"));
  const middleware = readFileSync(new URL("../src/persistenceMiddleware.js", import.meta.url), "utf8");
  assert.match(middleware, /req\.path === "\/attendance\/kiosk\/identify"/, "the identify check is a read-only POST");
});

test("split shift (Codex review on b9c71e0): two pairs on one draft, a reviewer's correction is kept, replays change nothing, no hours", async () => {
  const { db, qr } = await world();
  const card = { badge_token: qr("u_tech"), pin: PIN.tech, dispatch_card_id: "job_mine" };
  const ids = { in1: randomUUID(), out1: randomUUID(), in2: randomUUID(), out2: randomUUID() };
  await call(clockIn, db, "u_supervisor", card, { clientEventId: ids.in1 });                                  // 07:00
  const morning = await call(clockOut, db, "u_supervisor", card, { at: T0 + 4 * H, clientEventId: ids.out1 });   // 11:00
  const sheet = sheets(db)[0];
  assert.deepEqual([sheet.start_time, sheet.end_time, morning.body.data.timesheet_draft.outcome], ["07:00", "11:00", "completed"]);

  // A reviewer corrects the start to 07:15 through the normal Timesheet edit.
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await updateWorksheet({ db, params: { id: sheet.id }, body: { start_time: "07:15", end_time: "11:00" }, user: { id: "u_supervisor" }, store: { audit: () => {} } }, res);
  assert.equal(res.code, 200, JSON.stringify(res.body));
  assert.equal(sheet.start_time, "07:15");

  const afterIn = await call(clockIn, db, "u_supervisor", card, { at: T0 + 6 * H, clientEventId: ids.in2 });    // 13:00
  assert.equal(afterIn.body.data.timesheet_draft.outcome, "linked");
  const afternoon = await call(clockOut, db, "u_supervisor", card, { at: T0 + 10 * H, clientEventId: ids.out2 }); // 17:00
  assert.equal(sheets(db).length, 1);
  assert.deepEqual(sheet.attendance_window.sessions.map((x) => [x.clock_in_time, x.clock_out_time]), [["07:00", "11:00"], ["13:00", "17:00"]]);
  assert.deepEqual([sheet.start_time, sheet.end_time], ["07:15", "11:00"], "the reviewer's correction is never overwritten");
  const view = afternoon.body.data.timesheet_draft;
  assert.deepEqual([view.clock_in_time, view.clock_out_time, view.split], ["13:00", "17:00", true], "the summary pairs the afternoon clock-in with the afternoon clock-out");
  assert.equal(view.times_note, splitSessionsNote(sheet.attendance_window.sessions));
  const split = sheet.server_checks.flags.find((f) => f.code === "ATTENDANCE_SPLIT_SESSIONS");
  assert.deepEqual([split?.severity, /07:00–11:00, 13:00–17:00/.test(split?.message)], ["warning", true]);

  const frozen = JSON.stringify(sheet);
  for (const [action, id, at] of [[clockOut, ids.out1, T0 + 4 * H], [clockOut, ids.out2, T0 + 10 * H]]) {
    const replay = await call(action, db, "u_supervisor", card, { at: at + 60000, clientEventId: id });
    assert.deepEqual([replay.status, replay.body.data.replayed, replay.body.data.timesheet_draft.outcome], [200, true, "unchanged"]);
  }
  assert.equal(JSON.stringify(sheet), frozen, "replaying either clock-out changes nothing");
  assert.deepEqual([sheets(db).length, db.attendance_events.length, sheet.attendance_evidence_ids.length], [1, 4, 4]);
  assert.deepEqual(sheet.hours_breakdown, { normal: 0, ot_15: 0, ot_20: 0 }, "this path never calculates hours");
  assert.equal(sheet.approved_by, null);
});

test("an untouched single-session fill is replaced by nothing (not a bridged window) when a second session starts", async () => {
  const { db, qr } = await world();
  const card = { badge_token: qr("u_tech"), pin: PIN.tech, dispatch_card_id: "job_mine" };
  await call(clockIn, db, "u_supervisor", card);
  await call(clockOut, db, "u_supervisor", card, { at: T0 + 4 * H });
  assert.deepEqual([sheets(db)[0].start_time, sheets(db)[0].end_time], ["07:00", "11:00"]);
  await call(clockIn, db, "u_supervisor", card, { at: T0 + 6 * H });
  assert.deepEqual([sheets(db)[0].start_time, sheets(db)[0].end_time], [null, null], "cleared as soon as the day is known to be split");
  assert.equal(sheets(db)[0].attendance_window.sessions.length, 2);
});

test("induction is advisory for attendance and judged the same way by check-worker and clock-in, at the same moment", async () => {
  const { db, qr } = await world();
  // The induction is valid on the Job Card's scheduled start but has expired by the clock-in moment.
  db.mine_site_inductions[0].expiry_date = "2026-12-14T04:00:00.000Z";
  db.dispatch_cards[0].scheduled_start = "2026-12-13T05:00:00.000Z";
  const check = await call(identifyKioskWorker, db, "u_supervisor", { staff_id: "260001", dispatch_card_id: "job_mine" });
  const inn = await call(clockIn, db, "u_supervisor", { badge_token: qr("u_tech"), pin: PIN.tech, dispatch_card_id: "job_mine" });
  assert.deepEqual([check.body.data.induction.status, check.body.data.induction.clock_action], ["EXCEPTION", "allowed"]);
  assert.equal(inn.status, 201, "an induction exception never refuses the clock action (advisory policy)");
  assert.deepEqual(inn.body.data.induction, { status: check.body.data.induction.status, message: check.body.data.induction.message });
  const sheet = sheets(db)[0];
  assert.deepEqual(sheet.induction_exceptions.map((x) => [x.clock_in_event_id, x.code]), [[db.attendance_events[0].id, "MINE_INDUCTION_EXPIRED"]]);
  assert.equal(sheet.server_checks.flags.find((f) => f.code === "INDUCTION_EXCEPTION")?.severity, "warning");
  // A worker with no induction at all: same answer on both paths, and still recorded.
  const legacyCheck = await call(identifyKioskWorker, db, "u_supervisor", { staff_id: "ORW-ABCDEF", dispatch_card_id: "job_mine" });
  const legacyIn = await call(clockIn, db, "u_supervisor", { staff_id: "ORW-ABCDEF", pin: PIN.legacy, dispatch_card_id: "job_mine" });
  assert.deepEqual([legacyCheck.body.data.induction.status, legacyIn.body.data.induction.status, legacyIn.status], ["EXCEPTION", "EXCEPTION", 201]);
  // A valid induction records no exception.
  const { db: db2, qr: qr2 } = await world();
  await call(clockIn, db2, "u_supervisor", { badge_token: qr2("u_tech"), pin: PIN.tech, dispatch_card_id: "job_mine" });
  assert.equal(sheets(db2)[0].induction_exceptions, undefined);
});

test("out-of-order or wrong-date evidence never invents a time window, before or after a reviewer entry", async () => {
  const { db } = await world();
  const store = { id: (prefix) => `${prefix}_ooo_${++ids}`, audit: () => {} };
  const actor = { id: "u_supervisor" };
  const technician = db.users.find((u) => u.id === "u_tech");
  const dispatch = db.dispatch_cards[0];
  const at = (ms) => new Date(ms).toISOString();
  const clockIn = (id, ms, siteDate = "2026-12-14") => ({ id, event_type: "clock_in", capture_channel: "shared_kiosk", technician_id: "u_tech", server_time: at(ms), site_date: siteDate });
  const clockOut = (id, ms, siteDate = "2026-12-14") => ({ id, event_type: "clock_out", capture_channel: "shared_kiosk", technician_id: "u_tech", server_time: at(ms), site_date: siteDate });
  const sessionOf = (inn, flags = []) => ({ clock_in: { id: inn.id, at: inn.server_time }, site_date: inn.site_date, dispatch_card_id: "job_mine", flags });

  // 1. A clock-out stamped before its clock-in (11:00 in, 09:00 out).
  const in1 = clockIn("ev_in_1", T0 + 4 * H);
  const { sheet } = startKioskDraft({ db, store, actor, technician, dispatch, event: in1 });
  completeKioskDraft({ db, store, actor, event: clockOut("ev_out_1", T0 + 2 * H), session: sessionOf(in1) });
  assert.deepEqual([sheet.start_time, sheet.end_time, sheet.attendance_window.filled], [null, null, null]);
  assert.deepEqual([sheet.attendance_window.sessions[0].usable, sheet.attendance_window.sessions[0].reason], [false, "out_of_order"]);
  assert.equal(sheet.attendance_window.note, OUT_OF_ORDER_NOTE);

  // 2. A clock-in from the previous site date attached to this day's draft, closed today.
  const { db: db2 } = await world();
  const in2 = clockIn("ev_in_2", T0 - 10 * H, "2026-12-13");
  const sheet2 = startKioskDraft({ db: db2, store, actor, technician, dispatch, event: { ...in2, site_date: "2026-12-14" } }).sheet;
  sheet2.attendance_window.sessions[0].clock_in_site_date = "2026-12-13";
  completeKioskDraft({ db: db2, store, actor, event: clockOut("ev_out_2", T0 + 2 * H), session: sessionOf(in2) });
  assert.deepEqual([sheet2.start_time, sheet2.end_time, sheet2.attendance_window.sessions[0].reason], [null, null, "not_same_day"]);

  // 3. A shift longer than the allowed maximum, even on one date.
  const { db: db3 } = await world();
  const in3 = clockIn("ev_in_3", T0 - 4 * H);
  const sheet3 = startKioskDraft({ db: db3, store, actor, technician, dispatch, event: in3 }).sheet;
  completeKioskDraft({ db: db3, store, actor, event: clockOut("ev_out_3", T0 + 14 * H), session: sessionOf(in3, ["longer_than_max_shift"]) });
  assert.deepEqual([sheet3.start_time, sheet3.end_time, sheet3.attendance_window.note], [null, null, OVERNIGHT_NOTE]);

  // 4. A reviewer's entry stays exactly as entered whatever bad evidence arrives later.
  const { db: db4 } = await world();
  const in4 = clockIn("ev_in_4", T0);
  const sheet4 = startKioskDraft({ db: db4, store, actor, technician, dispatch, event: in4 }).sheet;
  Object.assign(sheet4, { start_time: "07:15", end_time: "11:00" });
  completeKioskDraft({ db: db4, store, actor, event: clockOut("ev_out_4", T0 - H), session: sessionOf(in4) });
  assert.deepEqual([sheet4.start_time, sheet4.end_time], ["07:15", "11:00"]);
  assert.deepEqual(sheet4.hours_breakdown, { normal: 0, ot_15: 0, ot_20: 0 });
});

test("Codex's split shift through the real handlers: the kiosk path changes only attendance fields and no payroll or billing record", async () => {
  const { db, qr } = await world();
  db.payroll_runs = [{ id: "pr_fict", status: "Draft" }];
  db.invoices = [{ id: "inv_fict", status: "Draft" }];
  const card = { badge_token: qr("u_tech"), pin: PIN.tech, dispatch_card_id: "job_mine" };
  const ATTENDANCE_FIELDS = new Set(["attendance_evidence_ids", "attendance_window", "start_time", "end_time", "updated_at", "server_checks", "induction_exceptions"]);
  const WRITABLE_COLLECTIONS = new Set(["attendance_events", "field_worksheets", "audit_logs", "attendance_pin_credentials"]);
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const step = async (action, at, { reviewerTimes } = {}) => {
    const dbBefore = clone(db);
    const sheetBefore = clone(sheets(db)[0] || null);
    const r = await call(action, db, "u_supervisor", card, { at });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const changedCollections = Object.keys(db).filter((key) => JSON.stringify(db[key]) !== JSON.stringify(dbBefore[key]));
    assert.deepEqual(changedCollections.filter((key) => !WRITABLE_COLLECTIONS.has(key)), [], "no payroll, billing or other record is touched");
    if (sheetBefore) {
      const sheet = sheets(db)[0];
      const changed = Object.keys({ ...sheet, ...sheetBefore }).filter((key) => JSON.stringify(sheet[key]) !== JSON.stringify(sheetBefore[key]));
      assert.deepEqual(changed.filter((key) => !ATTENDANCE_FIELDS.has(key)), [], `only attendance fields change (changed: ${changed.join(", ")})`);
      if (reviewerTimes) assert.deepEqual([sheet.start_time, sheet.end_time], reviewerTimes, "a reviewer's times are never changed by a clock event");
    }
    return r;
  };
  await step(clockIn, T0);                    // 07:00
  await step(clockOut, T0 + 4 * H);           // 11:00, fills 07:00-11:00
  const sheet = sheets(db)[0];
  Object.assign(sheet, { start_time: "07:15", end_time: "11:00", hours_breakdown: { normal: 3.75, ot_15: 0, ot_20: 0 }, hours: 3.75 }); // reviewer edit
  await step(clockIn, T0 + 6 * H, { reviewerTimes: ["07:15", "11:00"] });  // 13:00
  const last = await step(clockOut, T0 + 10 * H, { reviewerTimes: ["07:15", "11:00"] }); // 17:00
  assert.equal(sheets(db).length, 1);
  assert.deepEqual(sheet.attendance_window.sessions.map((x) => [x.clock_in_time, x.clock_out_time]), [["07:00", "11:00"], ["13:00", "17:00"]]);
  assert.deepEqual([last.body.data.timesheet_draft.clock_in_time, last.body.data.timesheet_draft.clock_out_time], ["13:00", "17:00"]);
  assert.deepEqual([sheet.hours_breakdown, sheet.hours, sheet.status, sheet.approved_by, sheet.submitted_by], [{ normal: 3.75, ot_15: 0, ot_20: 0 }, 3.75, "Draft", null, null],
    "the reviewer's hours stay as entered; nothing is approved or submitted");
  assert.ok(sheet.server_checks.flags.some((f) => f.code === "ATTENDANCE_SPLIT_SESSIONS"));
});
