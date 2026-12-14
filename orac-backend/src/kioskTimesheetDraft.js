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
//  * Any clock-out that closes a session whose clock-in is linked to an editable Timesheet completes the recorded
//    window: the clock-out is linked and, when the shift starts and ends on the same site date, start and end times
//    are filled from the server's clock events (site time). An overnight or over-long shift is NOT guessed: the times
//    stay empty with a note for the reviewer.
//  * It never fills Normal / 1.5 / 2.0 hours, never signs for the worker, never submits, acknowledges or approves.
//    The draft starts with zero hours, which cannot be submitted (dispatchController.submitWorksheet). The existing
//    review chain (worker sign-off, customer acknowledgement, Supervisor approval) still decides when hours count for
//    payroll or billing. Overtime rules, offline capture and signed-paper differences wait for their own decisions.
//  * Replays (same client_event_id) only describe the linked draft; they never write.
//  * It lives OUTSIDE src/attendance/ (which stays evidence-only) and subscribes to saved clock events in router.js.
import { randomBytes } from "node:crypto";
import { TIMESHEET_VERSION, classifyTimesheet, isTimesheetV2 } from "./timesheetModel.js";
import { ATTENDANCE_POLICY } from "./attendance/policy.js";

export const KIOSK_DRAFT_ORIGIN = "attendance_kiosk";
const EDITABLE = new Set(["Draft", "Returned_For_Correction"]);
export const OVERNIGHT_NOTE = "The shift did not start and end on the same site date (or ran longer than allowed), so the start and end times were not filled in. Enter them during review.";
export const SAME_MINUTE_NOTE = "Clock-in and clock-out were in the same minute, so the start and end times were not filled in.";
export const SEVERAL_SESSIONS_NOTE = "More than one clock-in was recorded for this day. Start is the first clock-in and end the last clock-out; breaks between them are not deducted. Check them before entering hours.";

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

// The safe summary returned to the kiosk screen. No hours, pay, sign-off or personal fields.
export function draftView(sheet, outcome) {
  if (!sheet) return null;
  return {
    id: sheet.id, status: sheet.status, work_date: sheet.work_date, dispatch_card_id: sheet.dispatch_card_id,
    start_time: sheet.start_time || null, end_time: sheet.end_time || null,
    clock_in_time: sheet.attendance_window?.clock_in_time || null, clock_out_time: sheet.attendance_window?.clock_out_time || null,
    times_note: sheet.attendance_window?.note || null, outcome
  };
}

// Kiosk clock-in. Returns { sheet, outcome } where outcome is "created", "linked" or "locked".
export function startKioskDraft({ db, store, actor, technician, dispatch, event }) {
  const now = new Date().toISOString();
  const existing = findDayTimesheet(db, { technicianId: technician.id, dispatchCardId: dispatch.id, workDate: event.site_date });
  if (existing) {
    if (!EDITABLE.has(existing.status)) return { sheet: existing, outcome: "locked" };
    const before = { ...existing, attendance_evidence_ids: [...(existing.attendance_evidence_ids || [])] };
    existing.attendance_evidence_ids = unique([...(existing.attendance_evidence_ids || []), event.id]);
    if (!existing.attendance_window?.clock_in_event_id) {
      existing.attendance_window = { ...(existing.attendance_window || {}), clock_in_event_id: event.id, clock_in_at: event.server_time, clock_in_time: siteClockTime(event.server_time) };
    }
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
    attendance_window: {
      clock_in_event_id: event.id, clock_in_at: event.server_time, clock_in_time: siteClockTime(event.server_time),
      clock_out_event_id: null, clock_out_at: null, clock_out_time: null, times_set: false, note: null
    }
  };
  sheet.server_checks = classifyTimesheet(sheet);
  (db.field_worksheets ||= []).push(sheet);
  store.audit(db, actor, "field_worksheet", sheet.id, "WORKSHEET_CREATED_FROM_ATTENDANCE", null, sheet);
  return { sheet, outcome: "created" };
}

// Any clock-out that closes a session. Returns null when the session's clock-in is not linked to a Timesheet,
// otherwise { sheet, outcome } where outcome is "completed" or "locked".
export function completeKioskDraft({ db, store, actor, event, session }) {
  const clockInId = session?.clock_in?.id;
  if (!clockInId) return null;
  const sheet = timesheetForEvent(db, clockInId);
  if (!sheet || sheet.technician_id !== event.technician_id) return null;
  if (!EDITABLE.has(sheet.status)) return { sheet, outcome: "locked" };

  const before = { ...sheet, attendance_window: { ...(sheet.attendance_window || {}) } };
  const window = { ...(sheet.attendance_window || {}) };
  if (!window.clock_in_time) { window.clock_in_event_id = clockInId; window.clock_in_at = session.clock_in.at; window.clock_in_time = siteClockTime(session.clock_in.at); }
  window.clock_out_event_id = event.id;
  window.clock_out_at = event.server_time;
  window.clock_out_time = siteClockTime(event.server_time);
  const start = window.clock_in_time;
  const end = window.clock_out_time;
  const sameDay = event.site_date === sheet.work_date && !session.flags?.includes("longer_than_max_shift");
  const linked = new Set(sheet.attendance_evidence_ids || []);
  const clockIns = (db.attendance_events || []).filter((item) => linked.has(item.id) && item.event_type === "clock_in").length;
  if (sameDay && toMinutes(end) > toMinutes(start)) {
    sheet.start_time = start;
    sheet.end_time = end;
    window.times_set = true;
    window.note = clockIns > 1 ? SEVERAL_SESSIONS_NOTE : null;
  } else {
    window.times_set = false;
    window.note = sameDay ? SAME_MINUTE_NOTE : OVERNIGHT_NOTE;
  }
  sheet.attendance_window = window;
  sheet.attendance_evidence_ids = unique([...(sheet.attendance_evidence_ids || []), event.id]);
  sheet.updated_at = new Date().toISOString();
  sheet.server_checks = classifyTimesheet(sheet);
  store.audit(db, actor, "field_worksheet", sheet.id, "WORKSHEET_ATTENDANCE_WINDOW_COMPLETED", before, sheet);
  return { sheet, outcome: "completed" };
}

// The clock-event subscriber registered in router.js (see attendance/clockEventHooks.js).
//  saved + kiosk clock-in on a Job Card -> start or reuse the day's draft
//  saved + any clock-out                -> complete the window of the draft linked to the session's clock-in
//  replayed                             -> describe the linked draft only, never write
// It also tells the clock handler to hold back the own-phone "Start Timesheet" prefill when the day's Timesheet
// already exists, so that prefill can never lead to a duplicate.
export function kioskTimesheetClockHook({ phase, db, store, actor, technician, dispatch, event, session }) {
  let result = null;
  if (phase === "replayed") {
    const linked = timesheetForEvent(db, event.id);
    result = linked ? { sheet: linked, outcome: "unchanged" } : null;
  } else if (event.event_type === "clock_in" && event.capture_channel === "shared_kiosk" && dispatch) {
    result = startKioskDraft({ db, store, actor, technician, dispatch, event });
  } else if (event.event_type === "clock_out") {
    result = completeKioskDraft({ db, store, actor, event, session });
  }
  const dayExists = Boolean(session?.dispatch_card_id
    && findDayTimesheet(db, { technicianId: technician.id, dispatchCardId: session.dispatch_card_id, workDate: session.site_date }));
  return { data: result ? { timesheet_draft: draftView(result.sheet, result.outcome) } : {}, suppressTimesheetPrefill: dayExists };
}
