// RATE-2A: pure proposed-hours calculation. No req/res, no DB read or write,
// no mutation of anything passed in. Mirrors worksheetRegisterLogic.js's
// consolidate() in spirit: given evidence, return a proposal and/or
// exceptions -- never a guess, never money, never an approval.
//
// Scope boundary, enforced by the shape of this file alone: there is no
// rate, price, quote line, PO, currency, or payroll field anywhere in the
// input or the output. This function cannot calculate pay, billing, an
// invoice amount, or anything payroll-related, because nothing here carries
// that information in or out.
import { siteDate } from "./eventStore.js";
import { dayTypeOf } from "../worksheetRegisterLogic.js";

export const EXCEPTION_CODES = Object.freeze({
  SCHEDULE_WINDOW_REQUIRED: "SCHEDULE_WINDOW_REQUIRED", // RATE-1's own code, reused verbatim
  SCAN_IN_MISSING: "SCAN_IN_MISSING",
  SCAN_OUT_MISSING: "SCAN_OUT_MISSING",
  SCAN_CONFLICT: "SCAN_CONFLICT",
  HOLIDAY_STATUS_UNVERIFIED: "HOLIDAY_STATUS_UNVERIFIED",
  LATE_ARRIVAL: "LATE_ARRIVAL",
  EARLY_FINISH: "EARLY_FINISH",
  OVERNIGHT_SPLIT: "OVERNIGHT_SPLIT",
  BREAK_UNCONFIRMED: "BREAK_UNCONFIRMED",
  // Reserved: cannot fire from current evidence. The event store has no field recording
  // whether an event was a fresh write or an idempotent replay response, and the
  // current system never queues a clock action offline at all (attendanceModel.js:
  // "Clock actions are never saved offline"). Named now, per the approved RATE-2
  // defaults, so the contract is complete and ready if that upstream evidence is ever
  // built -- never fabricated here.
  OFFLINE_PENDING_EVIDENCE: "OFFLINE_PENDING_EVIDENCE",
  REPLAY_NOTED: "REPLAY_NOTED"
});

const SEVERITY = Object.freeze({ BLOCKING: "blocking", WARNING: "warning" });
const MINUTES_PER_DAY = 1440;
const r2 = (n) => Math.round(Number(n) * 100) / 100;

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
function minutesOfTime(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

function minutesOfDayLocal(isoString, offsetMinutes) {
  const ms = Date.parse(isoString) + offsetMinutes * 60000;
  const d = new Date(ms);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

// Window ranges (in minutes-of-day) that count as "inside the scheduled window" for
// ANY single calendar date, independent of which date a multi-night dispatch
// nominally "started" on. A crossing window is active twice within one date: the
// tail of last night's shift (00:00 to end) and the start of tonight's (start to 24:00).
function inWindowRanges(window) {
  if (!window) return [];
  const startMin = minutesOfTime(window.start_time);
  const endMin = minutesOfTime(window.end_time);
  return window.crosses_midnight
    ? [[0, endMin], [startMin, MINUTES_PER_DAY]]
    : [[startMin, endMin]];
}

function overlapMinutes(segStart, segEnd, ranges) {
  let total = 0;
  for (const [rStart, rEnd] of ranges) {
    const start = Math.max(segStart, rStart);
    const end = Math.min(segEnd, rEnd);
    if (end > start) total += end - start;
  }
  return total;
}

// Splits one closed session into the portion(s) that fall on `targetDate`, at
// local midnight -- the approved overnight rule. A same-day session yields one
// segment; an overnight session yields up to two, one per date it touches.
function sessionSegmentsForDate(session, targetDate, offsetMinutes) {
  const inAt = session.clock_in?.at;
  const outAt = session.clock_out?.at;
  if (!inAt || !outAt) return [];
  const inDate = siteDate(Date.parse(inAt), offsetMinutes);
  const outDate = siteDate(Date.parse(outAt), offsetMinutes);
  const inMin = minutesOfDayLocal(inAt, offsetMinutes);
  const outMin = minutesOfDayLocal(outAt, offsetMinutes);
  const segments = [];
  if (inDate === outDate) {
    if (inDate === targetDate) segments.push({ startMin: inMin, endMin: outMin, isSessionStart: true, isSessionEnd: true, overnight: false });
    return segments;
  }
  // Overnight: split at local midnight. Only the portion(s) touching targetDate are returned.
  if (inDate === targetDate) segments.push({ startMin: inMin, endMin: MINUTES_PER_DAY, isSessionStart: true, isSessionEnd: false, overnight: true });
  if (outDate === targetDate) segments.push({ startMin: 0, endMin: outMin, isSessionStart: false, isSessionEnd: true, overnight: true });
  return segments;
}

function pushException(list, code, severity, message) {
  list.push({ code, severity, message });
}

/**
 * Pure proposed-hours calculation for one technician, one dispatch, one local date.
 *
 * @param {object} input
 * @param {number} input.siteUtcOffsetMinutes - ATTENDANCE_POLICY.site_utc_offset_minutes, never per-call overridden.
 * @param {string} input.dispatchLocalDate - "YYYY-MM-DD", the date being calculated.
 * @param {object|null} input.scheduleWindow - dispatch.schedule_window (RATE-1) or null.
 * @param {Array} input.sessions - deriveSessions() session objects already filtered to this
 *   technician + dispatch, each with { status, clock_in: {at}|null, clock_out: {at}|null, flags }.
 *   Not pre-filtered to the date -- this function decides what touches dispatchLocalDate.
 * @param {"holiday"|"not_holiday"|"unknown"} input.publicHolidayStatus - always "unknown" today (no calendar exists).
 * @param {number|null} input.breakMinutes - worker-entered, never clock-evidenced.
 * @param {boolean} input.breakConfirmed - explicit worker attestation; NEVER triggers a deduction (approved default).
 * @param {Array} [input.corrections] - always [] today; no correction-event infrastructure exists yet.
 * @returns {{status: "proposed"|"review_required", proposed: {normal:number, ot_15:number, ot_20:number}|null, exceptions: Array, basis: object}}
 */
export function proposeHoursBreakdown(input) {
  const {
    siteUtcOffsetMinutes,
    dispatchLocalDate,
    scheduleWindow,
    sessions = [],
    publicHolidayStatus = "unknown",
    breakMinutes = null,
    breakConfirmed = false,
    corrections = []
  } = input;

  const exceptions = [];
  const dayType = dayTypeOf(dispatchLocalDate);

  if (publicHolidayStatus === "unknown") {
    pushException(exceptions, EXCEPTION_CODES.HOLIDAY_STATUS_UNVERIFIED, SEVERITY.WARNING,
      "No approved public-holiday calendar exists yet. This date is classified provisionally as an ordinary " +
      `${dayType} and must be reviewed before being treated as confirmed.`);
  }

  if (breakMinutes !== null && breakMinutes !== undefined && !breakConfirmed) {
    pushException(exceptions, EXCEPTION_CODES.BREAK_UNCONFIRMED, SEVERITY.WARNING,
      "A break was entered but not confirmed. The proposed figure is the full (gross) elapsed time; no break was subtracted.");
  }

  const basis = {
    schedule_window: scheduleWindow || null,
    day_type: dayType,
    public_holiday_status: publicHolidayStatus,
    sessions: sessions.map((s) => ({ status: s.status, clock_in: s.clock_in?.at || null, clock_out: s.clock_out?.at || null, flags: s.flags || [] })),
    break_minutes_entered: breakMinutes ?? null,
    break_confirmed: Boolean(breakConfirmed),
    corrections_applied: Array.isArray(corrections) ? corrections : []
  };

  if (!scheduleWindow || !TIME_RE.test(scheduleWindow.start_time || "") || !TIME_RE.test(scheduleWindow.end_time || "")) {
    pushException(exceptions, EXCEPTION_CODES.SCHEDULE_WINDOW_REQUIRED, SEVERITY.BLOCKING,
      "This dispatch has no complete Operations-set schedule window. No hours can be proposed.");
    return { status: "review_required", proposed: null, exceptions, basis };
  }

  // Which sessions touch this date at all (by clock-in or clock-out site_date)?
  const touching = sessions.filter((s) => {
    const inDate = s.clock_in?.at ? siteDate(Date.parse(s.clock_in.at), siteUtcOffsetMinutes) : null;
    const outDate = s.clock_out?.at ? siteDate(Date.parse(s.clock_out.at), siteUtcOffsetMinutes) : null;
    return inDate === dispatchLocalDate || outDate === dispatchLocalDate;
  });

  const notClosed = touching.filter((s) => s.status !== "closed");
  if (notClosed.length) {
    for (const s of notClosed) {
      if (s.status === "orphan_clock_out") {
        pushException(exceptions, EXCEPTION_CODES.SCAN_IN_MISSING, SEVERITY.BLOCKING, "A clock-out was recorded with no matching clock-in.");
      } else if (s.status === "open" || s.status === "open_overdue") {
        pushException(exceptions, EXCEPTION_CODES.SCAN_OUT_MISSING, SEVERITY.BLOCKING, "A clock-in has no matching clock-out yet.");
      } else {
        pushException(exceptions, EXCEPTION_CODES.SCAN_CONFLICT, SEVERITY.BLOCKING, `Attendance evidence for this date is irregular (session status: ${s.status}).`);
      }
    }
    return { status: "review_required", proposed: null, exceptions, basis };
  }

  // Build every segment (date-clipped, midnight-split) from every closed session touching this date.
  const segments = [];
  for (const s of touching) {
    const segs = sessionSegmentsForDate(s, dispatchLocalDate, siteUtcOffsetMinutes);
    if (segs.some((seg) => seg.overnight)) {
      pushException(exceptions, EXCEPTION_CODES.OVERNIGHT_SPLIT, SEVERITY.WARNING,
        "This session crosses local midnight and has been split at the boundary; only the portion on this date is included here.");
    }
    segments.push(...segs);
  }

  if (!segments.length) {
    return { status: "review_required", proposed: null, exceptions, basis };
  }

  const sorted = [...segments].sort((a, b) => a.startMin - b.startMin);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i].startMin < sorted[i - 1].endMin) {
      pushException(exceptions, EXCEPTION_CODES.SCAN_CONFLICT, SEVERITY.BLOCKING, "Two attendance sessions on this date overlap.");
      return { status: "review_required", proposed: null, exceptions, basis };
    }
  }

  const windowStartMin = minutesOfTime(scheduleWindow.start_time);
  const windowEndMin = minutesOfTime(scheduleWindow.end_time);
  const ranges = inWindowRanges(scheduleWindow);

  // Zero grace: compare the day's genuine arrival/departure boundaries against the window,
  // independent of whether the window itself crosses midnight (the boundary times are the
  // same scheduled clock values either way).
  const arrival = sorted.find((s) => s.isSessionStart);
  const departure = [...sorted].reverse().find((s) => s.isSessionEnd);
  if (arrival && arrival.startMin > windowStartMin) {
    pushException(exceptions, EXCEPTION_CODES.LATE_ARRIVAL, SEVERITY.WARNING,
      "The worker clocked in after the scheduled window start. Only time actually worked is proposed.");
  }
  if (departure && departure.endMin < windowEndMin) {
    pushException(exceptions, EXCEPTION_CODES.EARLY_FINISH, SEVERITY.WARNING,
      "The worker clocked out before the scheduled window end. Only time actually worked is proposed.");
  }

  let normalMin = 0;
  let overtimeMin = 0;
  for (const seg of sorted) {
    const inside = overlapMinutes(seg.startMin, seg.endMin, ranges);
    normalMin += inside;
    overtimeMin += (seg.endMin - seg.startMin) - inside;
  }

  const overtimeBucket = dayType === "sunday" ? "ot_20" : "ot_15";
  const proposed = { normal: 0, ot_15: 0, ot_20: 0 };
  proposed.normal = r2(normalMin / 60);
  proposed[overtimeBucket] = r2(overtimeMin / 60);

  return { status: "proposed", proposed, exceptions, basis };
}
