// Mine-site Supervisor kiosk -> ONE draft Timesheet per worker, Job Card and site date.
//
// Brian's mine model (14 Dec 2026): Technicians carry the Staff ID card, not a phone. The Supervisor's device clocks
// them in and out, clock-in starts the day's Timesheet and clock-out completes its recorded time window.
//
// What this does, and what it deliberately does NOT do:
//  * A kiosk clock-in starts a Draft `field_worksheets` record (the ONE daily Timesheet, see timesheetModel.js) for
//    the Technician, Job Card and site date, with the clock-in linked as attendance evidence. If that day's
//    Timesheet already exists it is reused, never duplicated: a Draft (or a record returned for correction) gets the
//    clock-in linked to it, and a record already further along is left untouched.
//  * Every actual clock-in/clock-out pair is kept as its own session in attendance_window.sessions, so a split shift
//    (07:00-11:00 and 13:00-17:00) stays two pairs on one draft and a break is never bridged into one window.
//  * Start and end times are filled from server clock events (site time) ONLY when the day has exactly one completed,
//    same-site-date session and nobody has entered times yet. They are never overwritten: a reviewer's correction is
//    always kept. When a second session arrives, times that this module filled and nobody changed are removed (they
//    no longer describe the day) and the Timesheet is flagged for review; an edited value stays as the reviewer left
//    it. Overnight, over-long, same-minute or out-of-order sessions never produce a window.
//  * It never fills Normal / 1.5 / 2.0 hours, never signs for the worker, never submits, acknowledges or approves.
//    The draft starts with zero hours, which cannot be submitted (dispatchController.submitWorksheet). The existing
//    review chain (worker sign-off, customer acknowledgement, Supervisor approval) still decides when hours count for
//    payroll or billing. Overtime rules, offline capture and signed-paper differences wait for their own decisions.
//  * An induction exception at kiosk clock-in (advisory for attendance, see attendance/inductionStatus.js) is recorded
//    on the draft so the reviewer sees it before approval.
//  * Replays (same client_event_id) only describe the linked draft; they never write.
//  * It lives OUTSIDE src/attendance/ (which stays evidence-only) and subscribes to saved clock events in router.js.
import { randomBytes } from "node:crypto";
import { TIMESHEET_VERSION, classifyTimesheet, isTimesheetV2 } from "./timesheetModel.js";
import { ATTENDANCE_POLICY } from "./attendance/policy.js";

export const KIOSK_DRAFT_ORIGIN = "attendance_kiosk";
const EDITABLE = new Set(["Draft", "Returned_For_Correction"]);
export const OVERNIGHT_NOTE = "The shift did not start and end on the same site date (or ran longer than allowed), so the start and end times were not filled in. Enter them during review.";
export const SAME_MINUTE_NOTE = "Clock-in and clock-out were in the same minute, so the start and end times were not filled in.";
export const OUT_OF_ORDER_NOTE = "The clock-out is recorded before the clock-in, so the start and end times were not filled in. Check the clock evidence during review.";
export const REVIEWER_TIMES_KEPT_NOTE = "Start and end times were already entered, so they were kept as they are. Compare them with the clock session.";
export const sessionsLabel = (sessions) => sessions.map((s) => `${s.clock_in_time || "?"}–${s.clock_out_time || "open"}`).join(", ");
export const splitSessionsNote = (sessions) =>
  `More than one clock session was recorded for this day (${sessionsLabel(sessions)}). The Timesheet holds one start and end, so it was not filled from the clock; any times already entered were kept. Check the times and the break before entering hours.`;

// "HH:MM" on the site clock (Harare, fixed offset; same provisional offset the events use for their site date).
export function siteClockTime(iso, offsetMinutes = ATTENDANCE_POLICY.site_utc_offset_minutes) {
  const at = new Date(Date.parse(iso) + offsetMinutes * 60_000);
  return `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")}`;
}

const toMinutes = (hhmm) => { const m = /^(\d{2}):(\d{2})$/.exec(hhmm || ""); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const unique = (ids) => [...new Set(ids.filter(Boolean))];
const newId = (store, prefix) => (typeof store?.id === "function" ? store.id(prefix) : `${prefix}_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`);

// Same identity rule createWorksheet enforces: one worker + one date + one Job Card = one Timesheet.
export function findDayTimesheet(db, { technicianId, dispatchCardId, workDate }) {
  return (db.field_worksheets || []).find((sheet) => isTimesheetV2(sheet) && !sheet.superseded_by
    && sheet.dispatch_card_id === dispatchCardId && sheet.work_date === workDate && sheet.technician_id === technicianId) || null;
}

export function timesheetForEvent(db, eventId) {
  return (db.field_worksheets || []).find((sheet) => !sheet.superseded_by && (sheet.attendance_evidence_ids || []).includes(eventId)) || null;
}

function sessionFor(sheet, eventId) {
  return (sheet?.attendance_window?.sessions || []).find((s) => s.clock_in_event_id === eventId || s.clock_out_event_id === eventId) || null;
}

// The safe summary returned to the kiosk screen: the session this event belongs to, every session's times, and the
// Timesheet's current start/end. No hours, pay, sign-off or personal fields.
export function draftView(sheet, outcome, eventId) {
  if (!sheet) return null;
  const sessions = sheet.attendance_window?.sessions || [];
  const current = sessionFor(sheet, eventId);
  return {
    id: sheet.id, status: sheet.status, work_date: sheet.work_date, dispatch_card_id: sheet.dispatch_card_id,
    start_time: sheet.start_time || null, end_time: sheet.end_time || null,
    clock_in_time: current?.clock_in_time || null, clock_out_time: current?.clock_out_time || null,
    sessions: sessions.map((s) => ({ clock_in_time: s.clock_in_time || null, clock_out_time: s.clock_out_time || null })),
    split: sessions.length > 1,
    times_note: sheet.attendance_window?.note || null, outcome
  };
}

const sameTimes = (sheet, filled) => (sheet.start_time || null) === (filled?.start_time || null) && (sheet.end_time || null) === (filled?.end_time || null);

const NOTE_FOR_REASON = Object.freeze({ not_same_day: OVERNIGHT_NOTE, out_of_order: OUT_OF_ORDER_NOTE, same_minute: SAME_MINUTE_NOTE });

// Decide the Timesheet's start/end from its sessions without ever overwriting a person's entry.
function reconcileTimes(sheet) {
  const window = sheet.attendance_window;
  const sessions = window.sessions;
  const untouched = sameTimes(sheet, window.filled); // still exactly what this module last filled (or still empty)
  const only = sessions.length === 1 ? sessions[0] : null;
  if (only?.clock_out_event_id && only.usable) {
    if (!sheet.start_time && !sheet.end_time) {
      sheet.start_time = only.clock_in_time;
      sheet.end_time = only.clock_out_time;
      window.filled = { start_time: only.clock_in_time, end_time: only.clock_out_time };
      window.note = null;
    } else {
      window.note = untouched ? null : REVIEWER_TIMES_KEPT_NOTE;
    }
  } else {
    if (window.filled && untouched) { sheet.start_time = null; sheet.end_time = null; }
    if (untouched) window.filled = null;
    window.note = sessions.length > 1 ? splitSessionsNote(sessions)
      : only?.clock_out_event_id ? (NOTE_FOR_REASON[only.reason] || OVERNIGHT_NOTE) : null;
  }
  window.times_set = Boolean(window.filled) && sameTimes(sheet, window.filled) && Boolean(sheet.start_time);
}

function recordInductionException(sheet, event, induction) {
  if (induction?.status !== "EXCEPTION") return;
  const list = sheet.induction_exceptions || [];
  if (list.some((item) => item.clock_in_event_id === event.id)) return;
  sheet.induction_exceptions = [...list, { clock_in_event_id: event.id, code: induction.code, reason: induction.reason, recorded_at: event.server_time }];
}

function openSession(event) {
  return { clock_in_event_id: event.id, clock_in_at: event.server_time, clock_in_time: siteClockTime(event.server_time), clock_in_site_date: event.site_date,
    clock_out_event_id: null, clock_out_at: null, clock_out_time: null, usable: false, reason: null };
}

// Kiosk clock-in. Returns { sheet, outcome } where outcome is "created", "linked" or "locked".
export function startKioskDraft({ db, store, actor, technician, dispatch, event, induction }) {
  const now = new Date().toISOString();
  const existing = findDayTimesheet(db, { technicianId: technician.id, dispatchCardId: dispatch.id, workDate: event.site_date });
  if (existing) {
    if (!EDITABLE.has(existing.status)) return { sheet: existing, outcome: "locked" };
    const before = JSON.parse(JSON.stringify(existing));
    existing.attendance_evidence_ids = unique([...(existing.attendance_evidence_ids || []), event.id]);
    existing.attendance_window = { sessions: [], filled: null, note: null, times_set: false, ...(existing.attendance_window || {}) };
    existing.attendance_window.sessions = [...(existing.attendance_window.sessions || []), openSession(event)];
    reconcileTimes(existing);
    recordInductionException(existing, event, induction);
    existing.updated_at = now;
    existing.server_checks = classifyTimesheet(existing);
    store.audit(db, actor, "field_worksheet", existing.id, "WORKSHEET_ATTENDANCE_LINKED", before, existing);
    return { sheet: existing, outcome: "linked" };
  }

  const sheet = {
    id: newId(store, "ws"),
    dispatch_card_id: dispatch.id,
    technician_id: technician.id,
    technician_trade: technician.trade || null,
    quote_line_id: null,
    worker_type: "technician",
    worker_name: technician.name || null,
    worker_category: technician.trade || "",
    work_date: event.site_date,
    activity: "",
    timesheet_version: TIMESHEET_VERSION,
    hours_breakdown: { normal: 0, ot_15: 0, ot_20: 0 },
    hours: 0,
    start_time: null,
    end_time: null,
    tools_used: "",
    materials_used: [],
    outcomes: "",
    challenges: "",
    evidence_files: [],
    status: "Draft",
    submitted_by: null,
    supervisor_comment: "",
    approved_by: null,
    approved_at: null,
    created_by: actor.id,
    created_at: now,
    submitted_at: null,
    updated_at: now,
    created_from: KIOSK_DRAFT_ORIGIN,
    client_request_id: null,
    client_payload_hash: null,
    captured_offline_at: null,
    synced_at: null,
    attendance_evidence_ids: [event.id],
    attendance_window: { sessions: [openSession(event)], filled: null, note: null, times_set: false }
  };
  recordInductionException(sheet, event, induction);
  sheet.server_checks = classifyTimesheet(sheet);
  (db.field_worksheets ||= []).push(sheet);
  store.audit(db, actor, "field_worksheet", sheet.id, "WORKSHEET_CREATED_FROM_ATTENDANCE", null, sheet);
  return { sheet, outcome: "created" };
}

// Any clock-out that closes a session. Returns null when the session's clock-in is not linked to a Timesheet,
// otherwise { sheet, outcome } where outcome is "completed", "unchanged" or "locked".
export function completeKioskDraft({ db, store, actor, event, session }) {
  const clockInId = session?.clock_in?.id;
  if (!clockInId) return null;
  const sheet = timesheetForEvent(db, clockInId);
  if (!sheet || sheet.technician_id !== event.technician_id) return null;
  if (!EDITABLE.has(sheet.status)) return { sheet, outcome: "locked" };
  if (sessionFor(sheet, event.id)?.clock_out_event_id === event.id) return { sheet, outcome: "unchanged" }; // never twice

  const before = JSON.parse(JSON.stringify(sheet));
  const window = sheet.attendance_window = { sessions: [], filled: null, note: null, times_set: false, ...(sheet.attendance_window || {}) };
  window.sessions = [...(window.sessions || [])];
  let pair = window.sessions.find((s) => s.clock_in_event_id === clockInId);
  if (!pair) { pair = openSession({ id: clockInId, server_time: session.clock_in.at, site_date: session.site_date }); window.sessions.push(pair); }
  Object.assign(pair, { clock_out_event_id: event.id, clock_out_at: event.server_time, clock_out_time: siteClockTime(event.server_time) });
  const sameDate = (pair.clock_in_site_date || session.site_date) === sheet.work_date && event.site_date === sheet.work_date;
  const withinShift = !session.flags?.includes("longer_than_max_shift");
  const chronological = Date.parse(pair.clock_out_at) > Date.parse(pair.clock_in_at);
  const forward = chronological && toMinutes(pair.clock_out_time) > toMinutes(pair.clock_in_time);
  pair.usable = sameDate && withinShift && forward;
  pair.reason = pair.usable ? null : !chronological ? "out_of_order" : !sameDate || !withinShift ? "not_same_day" : "same_minute";
  reconcileTimes(sheet);
  sheet.attendance_evidence_ids = unique([...(sheet.attendance_evidence_ids || []), event.id]);
  sheet.updated_at = new Date().toISOString();
  sheet.server_checks = classifyTimesheet(sheet);
  store.audit(db, actor, "field_worksheet", sheet.id, "WORKSHEET_ATTENDANCE_WINDOW_COMPLETED", before, sheet);
  return { sheet, outcome: "completed" };
}

// The clock-event subscriber registered in router.js (see attendance/clockEventHooks.js).
//  saved + kiosk clock-in on a Job Card -> start or reuse the day's draft
//  saved + any clock-out                -> complete the session of the draft linked to the session's clock-in
//  replayed                             -> describe the linked draft only, never write
// It also tells the clock handler to hold back the own-phone "Start Timesheet" prefill when the day's Timesheet
// already exists, so that prefill can never lead to a duplicate.
export function kioskTimesheetClockHook({ phase, db, store, actor, technician, dispatch, event, session, induction }) {
  let result = null;
  if (phase === "replayed") {
    const linked = timesheetForEvent(db, event.id);
    result = linked ? { sheet: linked, outcome: "unchanged" } : null;
  } else if (event.event_type === "clock_in" && event.capture_channel === "shared_kiosk" && dispatch) {
    result = startKioskDraft({ db, store, actor, technician, dispatch, event, induction });
  } else if (event.event_type === "clock_out") {
    result = completeKioskDraft({ db, store, actor, event, session });
  }
  const dayExists = Boolean(session?.dispatch_card_id
    && findDayTimesheet(db, { technicianId: technician.id, dispatchCardId: session.dispatch_card_id, workDate: session.site_date }));
  return { data: result ? { timesheet_draft: draftView(result.sheet, result.outcome, event.id) } : {}, suppressTimesheetPrefill: dayExists };
}
