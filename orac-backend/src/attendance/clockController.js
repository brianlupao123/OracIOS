import { requirePermission, roles } from "../permissions.js";
import { requestNowMs, IDEMPOTENCY_REPLAY_HEADER } from "../idempotency.js";
import { attendanceEnabled, featureDisabled } from "./flag.js";
import { validatePinFormat } from "./pin.js";
import { authenticateBadgeAndPin, resolveAttendanceCredential } from "./credentials.js";
import { appendEvent, findByClientEventId, eventsOf } from "./eventStore.js";
import { clockState, deriveSessions } from "./sessions.js";
import { validateClockDispatch, isActiveAttendanceDispatch } from "./dispatchScope.js";
import { WORKER_REF_RE } from "../workerRef.js";
import { isAssignedToDispatch } from "../dispatchAssignment.js";
import { findStaffCardAssets } from "../staffCardAssets.js";
import { checkMineInductionGate } from "../services/expiryWatcherService.js";
import { runClockEventHooks } from "./clockEventHooks.js";

// Clock-in / clock-out. Evidence only: each accepted action appends ONE raw event through appendEvent(), the single
// writer of the immutable chain. Nothing here computes, stores or returns hours, and nothing else in ORAC reads the
// result. Order of every handler: permission, dark flag, request shape, badge + PIN, replay, state guard, append.
//
//  * Time is the server's (requestNowMs). The request body has no time, sequence, hash or channel field, and the
//    schema strips anything extra.
//  * capture_channel is derived, never supplied: the technician presenting their OWN badge on their own signed-in
//    session is "self_phone"; any other signed-in user (a Supervisor) presenting a badge is "shared_kiosk".
//    A Technician session can only ever present that technician's own badge.
//  * Retry safety is the event store's client_event_id (UUID v4, scoped to the technician). A retry of an action
//    that was already saved still needs the badge + PIN, then returns the ORIGINAL event with 200 and writes
//    nothing. The replay check runs BEFORE the state guard, otherwise a lost-response retry of a clock_in would be
//    refused as "already clocked in".
//  * State comes from clockState(): clock_in is refused while a shift is open, clock_out while none is. An open
//    shift older than max_open_shift_hours is "out" for clockState, so clock_out is refused with its own code
//    (Supervisor review, never an automatic or invented clock-out) and clock_in stays possible, which the derived
//    sessions then report as "unclosed". The whole read-check-append runs inside the request's store lock
//    (persistenceMiddleware), so two simultaneous requests cannot both pass the guard.
//  * Wrong-PIN counters are saved although the answer is an error (req.persistOnFailure), exactly like the PIN
//    change handler. A refused action (state, dispatch, id reuse) saves nothing.
function getActor(req) {
  return req.user?.id ? req.db.users.find((user) => user.id === req.user.id) : null;
}

function refuse(res, status, code, message, extra = {}) {
  return res.status(status).json({ success: false, code, message, ...extra });
}

// attempts_remaining is deliberately NOT forwarded: it exists only when the badge was valid, so it would tell a
// caller which half of "badge or PIN" was wrong. The lock wait is forwarded (a holder needs it).
function refuseCredentials(res, auth) {
  const extra = auth.retry_after_seconds !== undefined ? { retry_after_seconds: auth.retry_after_seconds } : {};
  return refuse(res, auth.status, auth.code, auth.message, extra);
}

function eventView(event) {
  return {
    id: event.id, seq: event.seq, event_type: event.event_type, server_time: event.server_time, site_date: event.site_date,
    dispatch_card_id: event.dispatch_card_id, capture_channel: event.capture_channel
  };
}

function clockAction(eventType) {
  return async function clockHandler(req, res) {
    const actor = getActor(req); requirePermission(actor, "clockAttendance");
    if (!attendanceEnabled()) return featureDisabled(res);
    const body = req.body;
    // Mine-site kiosk rules, checked before any PIN is tried so a refused request never uses a PIN attempt:
    // the printed Staff ID may be typed only at a Supervisor's kiosk, and every kiosk action names its Job Card.
    const kiosk = actor.role !== roles.TECHNICIAN;
    if (body.staff_id && !kiosk) {
      return refuse(res, 400, "ATTENDANCE_TYPED_ID_KIOSK_ONLY", "Type a printed Staff ID only at a Supervisor's kiosk. Scan your card instead.");
    }
    if (kiosk && !body.dispatch_card_id) {
      return refuse(res, 400, "ATTENDANCE_JOB_CARD_REQUIRED", "Choose the Job Card before clocking a technician in or out.");
    }
    const formatError = validatePinFormat(body.pin);
    if (formatError) return res.status(400).json({ success: false, message: formatError });
    const nowMs = requestNowMs(req);
    const clientEventId = body.client_event_id.toLowerCase();

    // Kiosk scope before the PIN: an unassigned Supervisor, or a Technician who is not on that Job Card, is refused
    // without trying the PIN, so a kiosk can never spend or lock the PIN attempts of workers outside its own Job Card.
    // An unknown card or Staff ID falls through to the uniform refusal below. A retry of a saved event is exempt
    // (step 1 still returns the original), so a replay keeps working exactly as before.
    if (kiosk) {
      const presented = resolveAttendanceCredential(req.db, { badgeToken: body.badge_token, staffId: body.staff_id }, nowMs);
      const presentedTechnician = presented ? (req.db.users || []).find((user) => user.id === presented.technician_id) : null;
      if (presentedTechnician && !findByClientEventId(req.db, presentedTechnician.id, clientEventId)) {
        const scope = validateClockDispatch({ db: req.db, dispatchCardId: body.dispatch_card_id, technician: presentedTechnician, actor });
        if (!scope.ok) return refuse(res, scope.status, scope.code, scope.message);
      }
    }

    const auth = await authenticateBadgeAndPin(req.db, {
      badgeToken: body.badge_token,
      staffId: body.staff_id,
      pin: body.pin,
      expectedTechnicianId: actor.role === roles.TECHNICIAN ? actor.id : undefined
    }, nowMs);
    if (!auth.ok) {
      if (auth.persist) {
        req.persistOnFailure = true;
        req.store.audit(req.db, actor, "attendance_pin", auth.technician.id,
          auth.failure === "locked" ? "ATTENDANCE_PIN_LOCKED" : "ATTENDANCE_PIN_FAILED", null, { context: eventType });
      }
      return refuseCredentials(res, auth);
    }

    const technician = auth.technician;
    const dispatchCardId = body.dispatch_card_id ?? null;
    const input = {
      technician_id: technician.id, badge_id: auth.badge.id, dispatch_card_id: dispatchCardId, event_type: eventType,
      recorded_by_user_id: actor.id, capture_channel: actor.id === technician.id ? "self_phone" : "shared_kiosk",
      client_event_id: clientEventId
    };
    const respondOk = (event, replayed, dispatch = null) => {
      const state = clockState(req.db, technician.id, nowMs);
      const closedSession = event.event_type === "clock_out"
        ? deriveSessions(req.db, { technicianId: technician.id }).find((item) => item.clock_out?.id === event.id) || null
        : null;
      // Subscribers outside attendance (the kiosk draft Timesheet) react here. A replay never writes.
      const hooked = runClockEventHooks({ phase: replayed ? "replayed" : "saved", db: req.db, store: req.store, actor, technician,
        dispatch, event, session: closedSession });
      const session = actor.id === technician.id && state.state === "out" ? closedSession : null;
      // The own-phone "Start Timesheet" prefill is not offered when that day's Timesheet already exists (for example
      // one a kiosk clock-in started), so it can never lead to a duplicate.
      const timesheetContext = !hooked.suppressTimesheetPrefill && session?.status === "closed" && !session.flags.length && session.dispatch_card_id
        ? {
            dispatch_card_id: session.dispatch_card_id,
            work_date: session.site_date,
            clock_out_event_id: event.id,
            staff_id: WORKER_REF_RE.test(technician.worker_ref || "") ? technician.worker_ref : null,
            trade: technician.trade || null
          }
        : null;
      if (replayed) res.set(IDEMPOTENCY_REPLAY_HEADER, "true");
      res.set("Cache-Control", "no-store");
      return res.status(replayed ? 200 : 201).json({ success: true, data: {
        replayed, event: eventView(event), technician: { id: technician.id, name: technician.name || null },
        state: state.state, open_since: state.open?.since || null, evidence_only: true,
        ...(timesheetContext ? { timesheet_context: timesheetContext } : {}),
        ...hooked.data } });
    };
    const guarded = (fn) => {
      try { return fn(); } catch (error) {
        if (typeof error?.code === "string" && error.code.startsWith("ATTENDANCE_") && error.status < 500) {
          return refuse(res, error.status, error.code, error.message);
        }
        throw error;
      }
    };

    // 1. Retry of something already saved: same content returns the original, different content is a 409.
    if (findByClientEventId(req.db, technician.id, clientEventId)) {
      return guarded(() => { const { event } = appendEvent(req.db, input, { nowMs }); return respondOk(event, true); });
    }

    // 2. Active dispatch + roster + Supervisor assignment validation.
    const dispatchCheck = validateClockDispatch({ db: req.db, dispatchCardId, technician, actor });
    if (!dispatchCheck.ok) {
      return refuse(res, dispatchCheck.status, dispatchCheck.code, dispatchCheck.message);
    }

    // 3. State guard.
    const current = clockState(req.db, technician.id, nowMs);
    if (eventType === "clock_in" && current.state === "in") {
      return refuse(res, 409, "ATTENDANCE_ALREADY_CLOCKED_IN", "This technician is already clocked in. Clock out first.", { open_since: current.open.since });
    }
    if (eventType === "clock_out" && current.state === "out") {
      return current.overdue
        ? refuse(res, 409, "ATTENDANCE_OPEN_SHIFT_OVERDUE", "The open shift is older than the allowed maximum and cannot be closed here. Ask a Supervisor to review it.", { open_since: current.overdue.since })
        : refuse(res, 409, "ATTENDANCE_NOT_CLOCKED_IN", "This technician is not clocked in.");
    }
    if (eventType === "clock_out" && dispatchCardId && current.open.dispatch_card_id && dispatchCardId !== current.open.dispatch_card_id) {
      return refuse(res, 409, "ATTENDANCE_DISPATCH_MISMATCH", "The open shift was started on a different dispatch.", { open_dispatch_card_id: current.open.dispatch_card_id });
    }
    const mine = eventsOf(req.db).filter((event) => event.technician_id === technician.id);
    const last = mine[mine.length - 1];
    if (last && nowMs < Date.parse(last.server_time)) {
      return refuse(res, 409, "ATTENDANCE_SERVER_CLOCK_BEHIND", "The server clock is behind this technician's last recorded event, so nothing was recorded.");
    }

    // 4. Append (the only write to the evidence chain). Subscribers run in respondOk, in this same saved request.
    return guarded(() => { const { event } = appendEvent(req.db, input, { nowMs }); return respondOk(event, false, dispatchCheck.dispatch); });
  };
}

export const clockIn = clockAction("clock_in");
export const clockOut = clockAction("clock_out");

// Supervisor kiosk: "who is this?" before the Technician types their PIN. Read-only (listed in
// persistenceMiddleware), no PIN, so no PIN attempt is used and nothing is written. Shows only what the Supervisor
// needs at the gate: name, photo, trade, Staff ID, the Job Card and the induction status for that site. Never
// email, phone, National ID, payroll number, bank details or pay. The Supervisor must be assigned to an active Job
// Card first, and only a Technician on that Job Card's roster is ever described; anything else gets one uniform
// answer, so the lookup cannot be used to browse other workers.
const WORKER_NOT_FOUND = ["ATTENDANCE_WORKER_NOT_FOUND", "No technician on this Job Card matches that card or Staff ID."];

export function identifyKioskWorker(req, res) {
  const actor = getActor(req); requirePermission(actor, "clockAttendance");
  if (!attendanceEnabled()) return featureDisabled(res);
  if (actor.role === roles.TECHNICIAN) {
    return refuse(res, 403, "ATTENDANCE_KIOSK_ONLY", "Only a Supervisor's kiosk can check a technician's card.");
  }
  const nowMs = requestNowMs(req);
  const dispatch = (req.db.dispatch_cards || []).find((card) => card.id === req.body.dispatch_card_id);
  if (!dispatch) return refuse(res, 400, "ATTENDANCE_DISPATCH_UNKNOWN", "That Job Card could not be found.");
  if (!isActiveAttendanceDispatch(req.db, dispatch)) return refuse(res, 409, "ATTENDANCE_DISPATCH_INACTIVE", "This Job Card is not active for attendance.");
  if (!isAssignedToDispatch(actor, dispatch, req.db)) {
    return refuse(res, 403, "ATTENDANCE_SUPERVISOR_NOT_ASSIGNED", "This Supervisor is not assigned to that Job Card.");
  }
  const credential = resolveAttendanceCredential(req.db, { badgeToken: req.body.badge_token, staffId: req.body.staff_id }, nowMs);
  const technician = credential ? (req.db.users || []).find((user) => user.id === credential.technician_id) : null;
  if (!technician || technician.is_active === false || technician.role !== roles.TECHNICIAN || !isAssignedToDispatch(technician, dispatch, req.db)) {
    return refuse(res, 404, ...WORKER_NOT_FOUND);
  }

  const quote = (req.db.quotes || []).find((item) => item.id === dispatch.quotation_id) || null;
  const mineSite = dispatch.mine_site || quote?.mine_site || quote?.site_location || dispatch.site_id || "";
  const gate = mineSite ? checkMineInductionGate(req.db.mine_site_inductions || [], technician.id, mineSite, dispatch.scheduled_start || new Date(nowMs).toISOString()) : null;
  const induction = !gate
    ? { status: "NOT_APPLICABLE", message: "No mine site is recorded on this Job Card." }
    : gate.allowed
      ? { status: "PASSED", message: "Induction and medical clearance are current for this site." }
      : { status: "BLOCKED", message: gate.code === "MINE_INDUCTION_MISSING" ? "No induction is on file for this site." : gate.code === "MEDICAL_FITNESS_FAILED" ? "Medical fitness clearance is missing for this site." : "The induction for this site has expired." };
  const photo = findStaffCardAssets(req.db, technician.id)?.issued?.photo_data_url || null;

  res.set("Cache-Control", "no-store");
  return res.json({ success: true, data: {
    technician: {
      name: technician.name || null,
      trade: technician.trade || null,
      staff_id: WORKER_REF_RE.test(technician.worker_ref || "") ? technician.worker_ref : null,
      photo_data_url: photo
    },
    job_card: { id: dispatch.id, number: dispatch.dispatch_number || null, site: mineSite || null },
    induction,
    clock_state: clockState(req.db, technician.id, nowMs).state,
    entry_method: credential.typed ? "typed_staff_id" : "scanned_card"
  } });
}
