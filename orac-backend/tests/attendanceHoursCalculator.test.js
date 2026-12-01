// RATE-2A: pure proposed-hours calculation tests. Fictional fixture data only.
// No DB, no HTTP -- these call the pure function directly, matching the
// existing worksheetRegisterLogic.js test style.
import test from "node:test";
import assert from "node:assert/strict";
import { proposeHoursBreakdown, EXCEPTION_CODES as CODE } from "../src/attendance/hoursCalculator.js";

const OFFSET = 120; // Harare/CAT, same constant as ATTENDANCE_POLICY.site_utc_offset_minutes

// Build a closed session from LOCAL date + local HH:MM in/out (same local calendar date, unless out< in
// numerically, in which case out is on the next local day -- used for the overnight test).
function closedSession({ inDate, inTime, outDate, outTime }) {
  const toUtcIso = (date, time) => {
    const [h, m] = time.split(":").map(Number);
    const utcH = h - OFFSET / 60;
    const d = new Date(`${date}T00:00:00.000Z`);
    d.setUTCHours(utcH, m, 0, 0);
    return d.toISOString();
  };
  return {
    status: "closed",
    clock_in: { at: toUtcIso(inDate, inTime) },
    clock_out: { at: toUtcIso(outDate || inDate, outTime) },
    flags: []
  };
}

function codesOf(exceptions) { return exceptions.map((e) => e.code).sort(); }

const windowDay = { start_time: "07:00", end_time: "16:00", crosses_midnight: false };
const windowNight = { start_time: "22:00", end_time: "06:00", crosses_midnight: true };

test("same-day shift, fully inside window", () => {
  const s = closedSession({ inDate: "2026-12-01", inTime: "07:00", outTime: "16:00" });
  const r = proposeHoursBreakdown({ siteUtcOffsetMinutes: OFFSET, dispatchLocalDate: "2026-12-01", scheduleWindow: windowDay, sessions: [s], publicHolidayStatus: "unknown" });
  assert.equal(r.status, "proposed");
  assert.deepEqual(r.proposed, { normal: 9, ot_15: 0, ot_20: 0 });
  assert.deepEqual(codesOf(r.exceptions), [CODE.HOLIDAY_STATUS_UNVERIFIED]);
});

test("early arrival and late finish: extra time outside the window is overtime, with no lateness/earliness exception", () => {
  const s = closedSession({ inDate: "2026-12-01", inTime: "06:30", outTime: "17:00" });
  const r = proposeHoursBreakdown({ siteUtcOffsetMinutes: OFFSET, dispatchLocalDate: "2026-12-01", scheduleWindow: windowDay, sessions: [s], publicHolidayStatus: "unknown" });
  assert.equal(r.status, "proposed");
  assert.deepEqual(r.proposed, { normal: 9, ot_15: 1.5, ot_20: 0 });
  assert.deepEqual(codesOf(r.exceptions), [CODE.HOLIDAY_STATUS_UNVERIFIED]);
});

test("late arrival (zero grace): one minute late is flagged, and the missed minutes are never fabricated as worked", () => {
  const s = closedSession({ inDate: "2026-12-01", inTime: "07:01", outTime: "16:00" });
  const r = proposeHoursBreakdown({ siteUtcOffsetMinutes: OFFSET, dispatchLocalDate: "2026-12-01", scheduleWindow: windowDay, sessions: [s], publicHolidayStatus: "unknown" });
  assert.equal(r.status, "proposed");
  assert.equal(r.proposed.normal, 8.98); // 8h59m
  assert.equal(r.proposed.ot_15, 0);
  assert.ok(codesOf(r.exceptions).includes(CODE.LATE_ARRIVAL));
});

test("early finish (zero grace): one minute early is flagged", () => {
  const s = closedSession({ inDate: "2026-12-01", inTime: "07:00", outTime: "15:59" });
  const r = proposeHoursBreakdown({ siteUtcOffsetMinutes: OFFSET, dispatchLocalDate: "2026-12-01", scheduleWindow: windowDay, sessions: [s], publicHolidayStatus: "unknown" });
  assert.ok(codesOf(r.exceptions).includes(CODE.EARLY_FINISH));
  assert.equal(r.proposed.normal, 8.98);
});

test("overnight shift: split at local midnight, each date classified and bucketed independently", () => {
  const s = closedSession({ inDate: "2026-12-01", inTime: "21:30", outDate: "2026-12-02", outTime: "06:30" });
  const day1 = proposeHoursBreakdown({ siteUtcOffsetMinutes: OFFSET, dispatchLocalDate: "2026-12-01", scheduleWindow: windowNight, sessions: [s], publicHolidayStatus: "unknown" });
  const day2 = proposeHoursBreakdown({ siteUtcOffsetMinutes: OFFSET, dispatchLocalDate: "2026-12-02", scheduleWindow: windowNight, sessions: [s], publicHolidayStatus: "unknown" });
  assert.deepEqual(day1.proposed, { normal: 2, ot_15: 0.5, ot_20: 0 });
  assert.ok(codesOf(day1.exceptions).includes(CODE.OVERNIGHT_SPLIT));
  assert.deepEqual(day2.proposed, { normal: 6, ot_15: 0.5, ot_20: 0 });
  assert.ok(codesOf(day2.exceptions).includes(CODE.OVERNIGHT_SPLIT));
  // Neither half is wrongly flagged late/early: the shift genuinely started early (21:30 < 22:00)
  // and genuinely finished late (06:30 > 06:00) relative to the window.
  assert.ok(!codesOf(day1.exceptions).includes(CODE.LATE_ARRIVAL));
  assert.ok(!codesOf(day2.exceptions).includes(CODE.EARLY_FINISH));
});

test("Sunday: outside-window time buckets as ot_20, not ot_15", () => {
  const s = closedSession({ inDate: "2026-11-29", inTime: "07:00", outTime: "18:00" }); // 2026-11-29 is a Sunday
  const r = proposeHoursBreakdown({ siteUtcOffsetMinutes: OFFSET, dispatchLocalDate: "2026-11-29", scheduleWindow: windowDay, sessions: [s], publicHolidayStatus: "unknown" });
  assert.deepEqual(r.proposed, { normal: 9, ot_15: 0, ot_20: 2 });
});

test("holiday status unknown (today's only real case): a figure is still proposed, but flagged unverified, never silently clean", () => {
  const s = closedSession({ inDate: "2026-12-01", inTime: "07:00", outTime: "16:00" });
  const r = proposeHoursBreakdown({ siteUtcOffsetMinutes: OFFSET, dispatchLocalDate: "2026-12-01", scheduleWindow: windowDay, sessions: [s], publicHolidayStatus: "unknown" });
  assert.ok(codesOf(r.exceptions).includes(CODE.HOLIDAY_STATUS_UNVERIFIED));
});

test("holiday status confirmed not_holiday (future state): the unverified exception does not fire", () => {
  const s = closedSession({ inDate: "2026-12-01", inTime: "07:00", outTime: "16:00" });
  const r = proposeHoursBreakdown({ siteUtcOffsetMinutes: OFFSET, dispatchLocalDate: "2026-12-01", scheduleWindow: windowDay, sessions: [s], publicHolidayStatus: "not_holiday" });
  assert.ok(!codesOf(r.exceptions).includes(CODE.HOLIDAY_STATUS_UNVERIFIED));
});

test("missing clock-in (orphan clock-out): no proposal", () => {
  const s = { status: "orphan_clock_out", clock_in: null, clock_out: { at: "2026-12-01T06:00:00.000Z" }, flags: ["clock_out_without_clock_in"] };
  const r = proposeHoursBreakdown({ siteUtcOffsetMinutes: OFFSET, dispatchLocalDate: "2026-12-01", scheduleWindow: windowDay, sessions: [s], publicHolidayStatus: "unknown" });
  assert.equal(r.status, "review_required");
  assert.equal(r.proposed, null);
  assert.ok(codesOf(r.exceptions).includes(CODE.SCAN_IN_MISSING));
});

test("missing clock-out (open session): no proposal", () => {
  const s = { status: "open", clock_in: { at: "2026-12-01T05:00:00.000Z" }, clock_out: null, flags: [] };
  const r = proposeHoursBreakdown({ siteUtcOffsetMinutes: OFFSET, dispatchLocalDate: "2026-12-01", scheduleWindow: windowDay, sessions: [s], publicHolidayStatus: "unknown" });
  assert.equal(r.status, "review_required");
  assert.equal(r.proposed, null);
  assert.ok(codesOf(r.exceptions).includes(CODE.SCAN_OUT_MISSING));
});

test("multiple sessions, clean (a clocked break: out then back in): summed correctly, no conflict", () => {
  const morning = closedSession({ inDate: "2026-12-01", inTime: "07:00", outTime: "11:00" });
  const afternoon = closedSession({ inDate: "2026-12-01", inTime: "12:00", outTime: "16:00" });
  const r = proposeHoursBreakdown({ siteUtcOffsetMinutes: OFFSET, dispatchLocalDate: "2026-12-01", scheduleWindow: windowDay, sessions: [morning, afternoon], publicHolidayStatus: "unknown" });
  assert.equal(r.status, "proposed");
  assert.deepEqual(r.proposed, { normal: 8, ot_15: 0, ot_20: 0 });
  assert.ok(!codesOf(r.exceptions).includes(CODE.SCAN_CONFLICT));
});

test("multiple sessions, overlapping: SCAN_CONFLICT, no proposal", () => {
  const a = closedSession({ inDate: "2026-12-01", inTime: "07:00", outTime: "12:00" });
  const b = closedSession({ inDate: "2026-12-01", inTime: "11:00", outTime: "16:00" });
  const r = proposeHoursBreakdown({ siteUtcOffsetMinutes: OFFSET, dispatchLocalDate: "2026-12-01", scheduleWindow: windowDay, sessions: [a, b], publicHolidayStatus: "unknown" });
  assert.equal(r.status, "review_required");
  assert.equal(r.proposed, null);
  assert.ok(codesOf(r.exceptions).includes(CODE.SCAN_CONFLICT));
});

test("break entered, not confirmed: gross time proposed unchanged, flagged BREAK_UNCONFIRMED", () => {
  const s = closedSession({ inDate: "2026-12-01", inTime: "07:00", outTime: "16:00" });
  const r = proposeHoursBreakdown({ siteUtcOffsetMinutes: OFFSET, dispatchLocalDate: "2026-12-01", scheduleWindow: windowDay, sessions: [s], publicHolidayStatus: "unknown", breakMinutes: 30, breakConfirmed: false });
  assert.equal(r.proposed.normal, 9); // gross, not 8.5 -- no automatic deduction
  assert.ok(codesOf(r.exceptions).includes(CODE.BREAK_UNCONFIRMED));
});

test("break entered and confirmed: STILL gross time proposed -- no automatic deduction even when confirmed", () => {
  const s = closedSession({ inDate: "2026-12-01", inTime: "07:00", outTime: "16:00" });
  const r = proposeHoursBreakdown({ siteUtcOffsetMinutes: OFFSET, dispatchLocalDate: "2026-12-01", scheduleWindow: windowDay, sessions: [s], publicHolidayStatus: "unknown", breakMinutes: 30, breakConfirmed: true });
  assert.equal(r.proposed.normal, 9);
  assert.ok(!codesOf(r.exceptions).includes(CODE.BREAK_UNCONFIRMED));
  assert.equal(r.basis.break_confirmed, true);
  assert.equal(r.basis.break_minutes_entered, 30);
});

test("no schedule window: SCHEDULE_WINDOW_REQUIRED, no proposal, evidence never queried", () => {
  const s = closedSession({ inDate: "2026-12-01", inTime: "07:00", outTime: "16:00" });
  const r = proposeHoursBreakdown({ siteUtcOffsetMinutes: OFFSET, dispatchLocalDate: "2026-12-01", scheduleWindow: null, sessions: [s], publicHolidayStatus: "unknown" });
  assert.equal(r.status, "review_required");
  assert.equal(r.proposed, null);
  assert.ok(codesOf(r.exceptions).includes(CODE.SCHEDULE_WINDOW_REQUIRED));
});

test("malformed window (missing end_time) is treated the same as no window", () => {
  const r = proposeHoursBreakdown({ siteUtcOffsetMinutes: OFFSET, dispatchLocalDate: "2026-12-01", scheduleWindow: { start_time: "07:00" }, sessions: [], publicHolidayStatus: "unknown" });
  assert.ok(codesOf(r.exceptions).includes(CODE.SCHEDULE_WINDOW_REQUIRED));
  assert.equal(r.proposed, null);
});

test("preserves original calculation inputs and result: basis echoes the exact inputs used", () => {
  const s = closedSession({ inDate: "2026-12-01", inTime: "07:00", outTime: "16:00" });
  const r = proposeHoursBreakdown({ siteUtcOffsetMinutes: OFFSET, dispatchLocalDate: "2026-12-01", scheduleWindow: windowDay, sessions: [s], publicHolidayStatus: "unknown" });
  assert.deepEqual(r.basis.schedule_window, windowDay);
  assert.equal(r.basis.day_type, "weekday");
  assert.equal(r.basis.sessions.length, 1);
  assert.equal(r.basis.sessions[0].clock_in, s.clock_in.at);
});

test("structural boundary: no rate, pay, billing, invoice, or payroll field exists anywhere in the output", () => {
  const s = closedSession({ inDate: "2026-12-01", inTime: "07:00", outTime: "16:00" });
  const r = proposeHoursBreakdown({ siteUtcOffsetMinutes: OFFSET, dispatchLocalDate: "2026-12-01", scheduleWindow: windowDay, sessions: [s], publicHolidayStatus: "unknown" });
  const serialized = JSON.stringify(r).toLowerCase();
  for (const forbidden of ["rate", "pay", "bill", "invoice", "payroll", "amount", "cost", "price", "currency"]) {
    assert.ok(!serialized.includes(forbidden), `output must not contain "${forbidden}"`);
  }
  assert.deepEqual(Object.keys(r.proposed).sort(), ["normal", "ot_15", "ot_20"]);
});
