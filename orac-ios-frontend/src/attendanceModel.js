// Attendance Part 4 UI model: pure helpers, no React, no browser storage, no logging.
//
// Contract source: orac-backend/src/attendance/{routes,schemas,clockController,flag,policy,badge}.js
//   GET  /attendance/status     -> { enabled, pin_length }            (viewAttendanceStatus: A, O, V, T)
//   POST /attendance/clock-in   -> body { badge_token, pin, client_event_id }   (clockAttendance: T, V)
//   POST /attendance/clock-out  -> same body
// The server derives the technician from the badge and the capture channel from the signed-in actor.
// There is no technician id, time, hours, channel or location field in the request, so this module never builds one.
//
// SECURITY: badge tokens, PINs and QR payloads live only in the caller's in-memory component state. Nothing in this
// file reads or writes localStorage, sessionStorage, cookies, the URL or any outbox, and nothing logs.

export const ATTENDANCE_ROUTE = "/attendance";
export const DISABLED_MESSAGE = "Attendance is not enabled yet."; // identical to the backend FEATURE_DISABLED message
export const DEFAULT_PIN_LENGTH = 6; // owner-fixed rule (policy.js); the live value comes from GET /attendance/status
export const MAX_BADGE_TOKEN_LENGTH = 128; // ClockActionSchema badge_token max
// Shape of a badge token as issued by badge.js. Used only to accept a SCANNED payload; the server remains the judge.
export const BADGE_TOKEN_SHAPE = /^ORAC-B1\.[A-Za-z0-9_-]{8,64}\.\d{10}\.[0-9a-f]{32}$/;
export const CLOCK_ACTIONS = Object.freeze(["clock_in", "clock_out"]);
export const CLOCK_PAYLOAD_KEYS = Object.freeze(["badge_token", "pin", "client_event_id"]);
// Supervisor kiosk only: the printed Staff ID typed when the card QR cannot be scanned, instead of badge_token.
export const TYPED_CLOCK_PAYLOAD_KEYS = Object.freeze(["staff_id", "pin", "client_event_id"]);

// Mirrors permissions.js clockAttendance: [Technician, Supervisor]. The server still decides every request.
const ROLE_MODES = Object.freeze({ Technician: "own", Supervisor: "kiosk" });

export function attendanceModeFor(role) {
  return Object.prototype.hasOwnProperty.call(ROLE_MODES, role) ? ROLE_MODES[role] : null;
}

export function pinLengthFrom(status) {
  const n = Number(status?.pin_length);
  return Number.isInteger(n) && n >= 4 && n <= 12 ? n : DEFAULT_PIN_LENGTH;
}

export function describeStatus(data) {
  return data?.enabled === true
    ? { enabled: true, pinLength: pinLengthFrom(data) }
    : { enabled: false, pinLength: pinLengthFrom(data), message: DISABLED_MESSAGE };
}

export function isValidPin(pin, length = DEFAULT_PIN_LENGTH) {
  return typeof pin === "string" && new RegExp(`^[0-9]{${length}}$`).test(pin);
}

const COMMON_WEAK_PINS = new Set(["123123", "121212", "112233", "654321", "159753", "696969", "123321", "246810", "000123", "202020"]);
export function isWeakAttendancePin(pin, length = DEFAULT_PIN_LENGTH) {
  if (!isValidPin(pin, length)) return false;
  if (/^(\d)\1+$/.test(pin)) return true;
  const digits = [...pin].map(Number);
  const steps = digits.slice(1).map((d, i) => d - digits[i]);
  if (steps.every((s) => s === 1) || steps.every((s) => s === -1)) return true;
  return COMMON_WEAK_PINS.has(pin);
}

export function sanitizePinInput(raw, length = DEFAULT_PIN_LENGTH) {
  return String(raw ?? "").replace(/\D/g, "").slice(0, length);
}

// Manual entry: trim only. Anything odd is left for the server's uniform refusal.
export function normalizeBadgeToken(raw) {
  if (typeof raw !== "string") return "";
  const token = raw.trim();
  return token.length > MAX_BADGE_TOKEN_LENGTH || /\s/.test(token) ? "" : token;
}

// Scanned payload: must already look like a badge token. A URL, text or another QR kind is rejected and never kept.
export function acceptScannedPayload(raw) {
  const token = normalizeBadgeToken(raw);
  return BADGE_TOKEN_SHAPE.test(token) ? { ok: true, token } : { ok: false };
}

export function acceptAttendanceScanPayload(raw) {
  const token = normalizeBadgeToken(raw);
  return /^SID1-[0-9A-F]{20}$/i.test(token)
    ? { ok: true, token: token.toUpperCase() }
    : acceptScannedPayload(token);
}

// A camera is required. When the native reader is missing, the scanner decodes frames on a canvas.
export function scannerSupport(env = globalThis) {
  const hasCamera = Boolean(env?.navigator?.mediaDevices && typeof env.navigator.mediaDevices.getUserMedia === "function");
  const hasDetector = typeof env?.BarcodeDetector === "function";
  const hasCanvas = typeof env?.document?.createElement === "function";
  return { supported: hasCamera && (hasDetector || hasCanvas), hasCamera, hasDetector };
}

export function newClientEventId(cryptoImpl = globalThis.crypto) {
  if (cryptoImpl && typeof cryptoImpl.randomUUID === "function") return cryptoImpl.randomUUID();
  if (cryptoImpl && typeof cryptoImpl.getRandomValues === "function") {
    const b = cryptoImpl.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  throw new Error("This browser cannot create a secure submission reference.");
}

// One client_event_id per intent (action + badge + dispatch). A retry after "no answer from the server" reuses the id, so the
// backend returns the original event instead of recording twice. Any definite server answer ends the intent.
// Held in memory only; never written anywhere.
export function createAttemptTracker(makeId = newClientEventId) {
  let current = null;
  return {
    idFor(action, badgeToken, dispatchCardId = "") {
      const key = `${action}\u0000${badgeToken}\u0000${dispatchCardId || ""}`;
      if (!current || current.key !== key) current = { key, id: makeId() };
      return current.id;
    },
    settle() { current = null; }
  };
}

// Printed Staff ID as a Supervisor might type it: six digits (spaces or dashes ignored) or a legacy ORW- reference.
// Mirrors normalizeTypedStaffId in orac-backend/src/workerRef.js. The number is printed on the card, so it is not a
// secret; the Technician's PIN still proves who is present.
export function normalizeTypedStaffId(raw) {
  if (typeof raw !== "string") return "";
  const text = raw.trim().toUpperCase();
  if (/^ORW[-\s]?[0-9A-Z]{6}$/.test(text)) return `ORW-${text.replace(/^ORW[-\s]?/, "")}`;
  const digits = text.replace(/[\s-]/g, "");
  return /^\d{6}$/.test(digits) ? digits : "";
}

export function buildClockPayload({ badgeToken, staffId, pin, clientEventId, dispatchCardId, pinLength = DEFAULT_PIN_LENGTH }) {
  const typed = staffId ? normalizeTypedStaffId(staffId) : "";
  if (staffId && !typed) throw new Error("Type the six-digit Staff ID printed on the card.");
  const token = typed ? "" : normalizeBadgeToken(badgeToken);
  if (!typed && !token) throw new Error("A badge is required.");
  if (!isValidPin(pin, pinLength)) throw new Error(`The PIN must be exactly ${pinLength} digits.`);
  if (typeof clientEventId !== "string" || !clientEventId) throw new Error("A submission reference is required.");
  const payload = typed ? { staff_id: typed, pin, client_event_id: clientEventId } : { badge_token: token, pin, client_event_id: clientEventId };
  if (typeof dispatchCardId === "string" && dispatchCardId.trim()) {
    payload.dispatch_card_id = dispatchCardId.trim();
  }
  return payload;
}

const MESSAGES = Object.freeze({
  FEATURE_DISABLED: DISABLED_MESSAGE,
  ATTENDANCE_CREDENTIALS_INVALID: "Badge or PIN not accepted.",
  ATTENDANCE_PIN_NOT_SET: "This technician has not set an attendance PIN yet.",
  ATTENDANCE_PIN_LOCKED: "PIN entry is locked for this badge. Try again later or ask Operations to reset the PIN.",
  ATTENDANCE_ALREADY_CLOCKED_IN: "This technician is already clocked in. Clock out first.",
  ATTENDANCE_NOT_CLOCKED_IN: "This technician is not clocked in.",
  ATTENDANCE_OPEN_SHIFT_OVERDUE: "The open shift is older than the allowed maximum and cannot be closed here. Ask a Supervisor to review it.",
  ATTENDANCE_SERVER_CLOCK_BEHIND: "Nothing was recorded because the server clock is behind the last recorded event.",
  ATTENDANCE_EVENT_ID_REUSED: "That submission could not be accepted. Please try again.",
  ATTENDANCE_DISPATCH_UNKNOWN: "The selected dispatch could not be found.",
  ATTENDANCE_DISPATCH_INACTIVE: "This dispatch is no longer active for attendance.",
  ATTENDANCE_NOT_ON_DISPATCH_ROSTER: "You are not assigned to this dispatch's roster.",
  ATTENDANCE_SUPERVISOR_NOT_ASSIGNED: "You are not assigned as Supervisor for this dispatch.",
  ATTENDANCE_DISPATCH_MISMATCH: "The open shift was started on a different dispatch.",
  ATTENDANCE_JOB_CARD_REQUIRED: "Choose the Job Card before clocking a technician in or out.",
  ATTENDANCE_TYPED_ID_KIOSK_ONLY: "Type a printed Staff ID only at a Supervisor's kiosk. Scan your card instead.",
  ATTENDANCE_KIOSK_ONLY: "Only a Supervisor's kiosk can check a technician's card.",
  ATTENDANCE_WORKER_NOT_FOUND: "No technician on this Job Card matches that card or Staff ID."
});
const GENERIC = "The attendance action could not be completed.";
const NETWORK = "No confirmation was received, so this action may or may not have been recorded. Check your connection and try again; retrying will not record it twice. Clock actions are never saved offline.";

// Fixed client wording by server code or status. The raw server message is never echoed (it can carry role or
// validation text), and the PIN, badge and request body are never part of any message.
export function describeAttendanceError(error) {
  if (error?.network) return { kind: "network", message: NETWORK, definite: false };
  if (error?.sessionExpired || error?.status === 401) return { kind: "session", message: "Your session has expired. Sign in again.", definite: true };
  const code = typeof error?.code === "string" ? error.code : "";
  if (code === "FEATURE_DISABLED") return { kind: "disabled", message: DISABLED_MESSAGE, definite: true };
  if (Object.prototype.hasOwnProperty.call(MESSAGES, code)) return { kind: "refused", code, message: MESSAGES[code], definite: true };
  if (error?.status === 403) return { kind: "forbidden", message: "Your account is not allowed to use attendance.", definite: true };
  if (error?.status === 400) return { kind: "invalid", message: "Check the badge and PIN and try again.", definite: true };
  if (error?.status === 429) return { kind: "busy", message: "Too many requests. Please wait a moment and try again.", definite: true };
  return { kind: "error", message: GENERIC, definite: typeof error?.status === "number" };
}

const EVENT_LABELS = Object.freeze({ clock_in: "Clock-in", clock_out: "Clock-out" });
const STATE_LABELS = Object.freeze({ in: "Clocked in", out: "Clocked out" });

// Reads only fields the backend returns (clockController respondOk). Anything unexpected is refused, not guessed.
export function summarizeClockResult(data, operator) {
  const type = data?.event?.event_type;
  if (!data || !EVENT_LABELS[type] || !STATE_LABELS[data.state] || !data.technician?.id) return null;
  const context = data.timesheet_context;
  const canStartTimesheet = type === "clock_out" && data.state === "out" &&
    data.event.capture_channel === "self_phone" && context?.dispatch_card_id &&
    /^\d{4}-\d{2}-\d{2}$/.test(context.work_date || "") &&
    context.clock_out_event_id && context.clock_out_event_id === data.event.id;
  return {
    replayed: data.replayed === true,
    eventLabel: EVENT_LABELS[type],
    serverTime: data.event.server_time || null,
    technicianName: data.technician.name || null,
    stateLabel: STATE_LABELS[data.state],
    state: data.state,
    openSince: data.open_since || null,
    channel: data.event.capture_channel === "shared_kiosk" ? "shared_kiosk" : data.event.capture_channel === "self_phone" ? "self_phone" : null,
    recordedBy: operator?.name || null,
    evidenceOnly: data.evidence_only === true,
    timesheetDraft: summarizeTimesheetDraft(data.timesheet_draft),
    inductionException: data.induction?.status === "EXCEPTION" && typeof data.induction.message === "string" ? data.induction.message : "",
    ...(canStartTimesheet ? {
      timesheetContext: {
        employeeId: data.technician.id,
        dispatchCardId: context.dispatch_card_id,
        workDate: context.work_date,
        clockOutEventId: context.clock_out_event_id,
        staffId: context.staff_id || "",
        trade: context.trade || ""
      }
    } : {})
  };
}

// The day's draft Timesheet a Supervisor kiosk clock-in starts (and a clock-out completes). Only these fields are
// read; nothing about hours is computed here. Unknown outcomes are dropped rather than guessed.
const DRAFT_OUTCOMES = Object.freeze(["created", "linked", "completed", "locked", "unchanged"]);
const HHMM = /^\d{2}:\d{2}$/;
export function summarizeTimesheetDraft(draft) {
  if (!draft || !DRAFT_OUTCOMES.includes(draft.outcome) || typeof draft.id !== "string") return null;
  return {
    id: draft.id,
    outcome: draft.outcome,
    status: typeof draft.status === "string" ? draft.status : "",
    workDate: /^\d{4}-\d{2}-\d{2}$/.test(draft.work_date || "") ? draft.work_date : "",
    startTime: HHMM.test(draft.start_time || "") ? draft.start_time : "",
    endTime: HHMM.test(draft.end_time || "") ? draft.end_time : "",
    clockInTime: HHMM.test(draft.clock_in_time || "") ? draft.clock_in_time : "",
    clockOutTime: HHMM.test(draft.clock_out_time || "") ? draft.clock_out_time : "",
    sessions: (Array.isArray(draft.sessions) ? draft.sessions : []).map((s) => ({
      clockInTime: HHMM.test(s?.clock_in_time || "") ? s.clock_in_time : "",
      clockOutTime: HHMM.test(s?.clock_out_time || "") ? s.clock_out_time : ""
    })),
    split: draft.split === true,
    note: typeof draft.times_note === "string" ? draft.times_note : ""
  };
}

const sessionList = (sessions) => sessions.map((s) => `${s.clockInTime || "?"} to ${s.clockOutTime || "open"}`).join(", ");

const STATUS_WORDS = Object.freeze({ Submitted: "submitted", Client_Acknowledged: "acknowledged by the customer", Approved: "approved" });
export function describeTimesheetDraft(draft) {
  if (!draft) return "";
  const review = "Normal, 1.5 and 2.0 hours are entered and checked in Timesheets before they count.";
  switch (draft.outcome) {
    case "created": return `Draft Timesheet started for ${draft.workDate || "today"}${draft.clockInTime ? `, clock-in ${draft.clockInTime}` : ""}. ${review}`;
    case "linked": return draft.split
      ? `New clock session started${draft.clockInTime ? ` at ${draft.clockInTime}` : ""} on this day's draft Timesheet. No second Timesheet was made.`
      : "Added to this day's existing draft Timesheet. No second Timesheet was made.";
    case "completed": return draft.split
      ? `Clock session ${draft.clockInTime || "?"} to ${draft.clockOutTime || "?"} recorded. This day has ${draft.sessions.length} clock sessions (${sessionList(draft.sessions)}), so the Timesheet times were not filled from the clock and any times already entered were kept. Check them and the break in Timesheets.`
      : draft.startTime && draft.endTime
      ? `Draft Timesheet time window recorded: ${draft.startTime} to ${draft.endTime}.${draft.note ? ` ${draft.note}` : ""} ${review}`
      : `Clock-out linked to the draft Timesheet. ${draft.note || "The start and end times were not filled in."}`;
    case "locked": return `This day's Timesheet is already ${STATUS_WORDS[draft.status] || "past Draft"}, so it was not changed.`;
    case "unchanged": return "This action was already saved. The same draft Timesheet is kept.";
    default: return "";
  }
}

// Supervisor kiosk "check worker": only the fields the screen shows. Anything unexpected is refused, not guessed.
// Induction is advisory for attendance (server: attendance/inductionStatus.js): an EXCEPTION never refuses clocking.
const INDUCTION_STATES = Object.freeze(["PASSED", "EXCEPTION", "NOT_APPLICABLE"]);
export function summarizeWorkerCheck(data) {
  const tech = data?.technician;
  if (!tech?.name || !data?.job_card?.id || !INDUCTION_STATES.includes(data?.induction?.status)) return null;
  const photo = typeof tech.photo_data_url === "string" && /^data:image\/(png|jpeg|webp);base64,/.test(tech.photo_data_url) ? tech.photo_data_url : "";
  return {
    name: tech.name,
    trade: tech.trade || "",
    staffId: tech.staff_id || "",
    photo,
    jobNumber: data.job_card.number || data.job_card.id,
    site: data.job_card.site || "",
    induction: { status: data.induction.status, message: typeof data.induction.message === "string" ? data.induction.message : "" },
    clockedIn: data.clock_state === "in",
    typed: data.entry_method === "typed_staff_id"
  };
}

export async function performWorkerCheck({ api, badgeToken, staffId, dispatchCardId }) {
  const typed = staffId ? normalizeTypedStaffId(staffId) : "";
  const token = typed ? "" : normalizeBadgeToken(badgeToken);
  if (!dispatchCardId) return { ok: false, info: { kind: "invalid", message: MESSAGES.ATTENDANCE_JOB_CARD_REQUIRED, definite: true }, local: true };
  if (!typed && !token) return { ok: false, info: { kind: "invalid", message: staffId ? "Type the six-digit Staff ID printed on the card." : "Scan the card or type its code first.", definite: true }, local: true };
  const payload = typed ? { staff_id: typed, dispatch_card_id: dispatchCardId } : { badge_token: token, dispatch_card_id: dispatchCardId };
  try {
    const worker = summarizeWorkerCheck(await api.identifyWorker(payload));
    return worker ? { ok: true, worker } : { ok: false, info: { kind: "error", message: GENERIC, definite: true } };
  } catch (error) {
    return { ok: false, info: describeAttendanceError(error) };
  }
}

// The whole clock call in one place so it can be tested without React. `api` is the attendance client.
export async function performClockAction({ api, action, badgeToken, staffId = "", pin, dispatchCardId = "", tracker, pinLength = DEFAULT_PIN_LENGTH, operator }) {
  if (!CLOCK_ACTIONS.includes(action)) throw new Error("Unknown attendance action.");
  const typed = staffId ? normalizeTypedStaffId(staffId) : "";
  const token = typed ? "" : normalizeBadgeToken(badgeToken);
  let payload;
  try {
    payload = buildClockPayload({
      badgeToken: token,
      staffId,
      pin,
      clientEventId: tracker.idFor(action, typed ? `staff-id:${typed}` : token, dispatchCardId),
      dispatchCardId,
      pinLength
    });
  } catch (error) {
    return { ok: false, info: { kind: "invalid", message: error.message, definite: true }, local: true };
  }
  try {
    const data = await (action === "clock_in" ? api.clockIn(payload) : api.clockOut(payload));
    tracker.settle();
    const summary = summarizeClockResult(data, operator);
    if (!summary) return { ok: false, info: { kind: "error", message: GENERIC, definite: true } };
    return { ok: true, summary };
  } catch (error) {
    const info = describeAttendanceError(error);
    if (info.definite) tracker.settle();
    return { ok: false, info };
  }
}
