import { requirePermission, roles } from "../permissions.js";
import { requestNowMs } from "../idempotency.js";
import { attendanceEnabled, featureDisabled } from "./flag.js";
import { ATTENDANCE_POLICY } from "./policy.js";
import { eventsOf, verifyChain, siteDate } from "./eventStore.js";
import { deriveSessions, clockState } from "./sessions.js";
import { isActiveAttendanceDispatch } from "./dispatchScope.js";
import { isAssignedToDispatch } from "../dispatchAssignment.js";
import { isDispatchInSalesPortfolio } from "../controllers/coreController.js";
import { proposeHoursBreakdown } from "./hoursCalculator.js";

function getActor(req) {
  return req.user?.id ? req.db.users.find((user) => user.id === req.user.id) : null;
}

function dispatchNumber(db, id) {
  if (!id) return null;
  return (db.dispatch_cards || []).find((card) => card.id === id)?.dispatch_number || null;
}

function userName(db, id) {
  if (!id) return null;
  return (db.users || []).find((u) => u.id === id)?.name || null;
}

function siteTimeHhMm(isoString) {
  const ms = Date.parse(isoString);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + ATTENDANCE_POLICY.site_utc_offset_minutes * 60000).toISOString().slice(11, 16);
}

function sanitizeReview(review) {
  return {
    id: review.id,
    event_id: review.event_id,
    dispatch_card_id: review.dispatch_card_id || null,
    status: review.status,
    note: review.note,
    reviewed_by_name: review.reviewed_by_name || null,
    reviewed_at: review.reviewed_at
  };
}

function projectEvent(db, event, reviewsByEvent) {
  return {
    id: event.id,
    seq: event.seq,
    technician_id: event.technician_id,
    technician_name: userName(db, event.technician_id),
    dispatch_card_id: event.dispatch_card_id || null,
    dispatch_number: dispatchNumber(db, event.dispatch_card_id),
    event_type: event.event_type,
    server_time: event.server_time,
    site_date: event.site_date,
    capture_channel: event.capture_channel,
    recorded_by_name: event.capture_channel === "shared_kiosk" ? userName(db, event.recorded_by_user_id) : null,
    reviews: (reviewsByEvent.get(event.id) || []).map(sanitizeReview),
    evidence_only: true
  };
}

// GET /attendance/dispatches - active, non-invoiced dispatches assigned to the signed-in Technician or Supervisor.
export function listAttendanceDispatches(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "clockAttendance");
  if (!attendanceEnabled()) return featureDisabled(res);

  const nowMs = requestNowMs(req);
  const dispatches = (req.db.dispatch_cards || [])
    .filter((card) => isActiveAttendanceDispatch(req.db, card) && isAssignedToDispatch(actor, card, req.db))
    .map((card) => ({
      id: card.id,
      dispatch_number: card.dispatch_number || card.id,
      status: card.status || "active",
      scheduled_start: card.scheduled_start || null,
      site_id: card.site_id || null,
      // RATE-1: read-only. No hours are calculated here or anywhere else from this field.
      schedule_window: card.schedule_window || null
    }));

  return res.json({
    success: true,
    data: {
      dispatches,
      self_clock_state: actor.role === roles.TECHNICIAN ? clockState(req.db, actor.id, nowMs) : null
    }
  });
}

// GET /attendance/technicians - active Technician users eligible for badge/PIN credential administration.
export function listAttendanceTechnicians(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "manageAttendanceBadges");
  if (!attendanceEnabled()) return featureDisabled(res);

  const nowMs = requestNowMs(req);
  const badges = req.db.attendance_badges || [];
  const pins = req.db.attendance_pin_credentials || [];
  const data = (req.db.users || [])
    .filter((user) => user.role === roles.TECHNICIAN && user.is_active !== false)
    .map((user) => {
      const cred = pins.find((p) => p.technician_id === user.id);
      const activeBadge = badges.find((b) => b.technician_id === user.id && b.status === "active");
      const lockedUntilMs = cred?.locked_until ? Date.parse(cred.locked_until) : 0;
      return {
        id: user.id,
        name: user.name || null,
        trade: user.trade || null,
        has_login: Boolean(user.password_hash),
        has_active_badge: Boolean(activeBadge),
        has_pin: Boolean(cred),
        pin_locked: Number.isFinite(lockedUntilMs) && lockedUntilMs > nowMs
      };
    })
    .sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id)));

  return res.json({ success: true, data });
}

// GET /attendance/events (and /attendance/history) - strictly role-scoped read-only attendance history.
export function listAttendanceHistory(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "viewAttendanceHistory");
  if (!attendanceEnabled()) return featureDisabled(res);

  const nowMs = requestNowMs(req);
  const qDispatch = req.query?.dispatch_card_id ? String(req.query.dispatch_card_id).trim() : null;
  const qTech = req.query?.technician_id ? String(req.query.technician_id).trim() : null;
  const qDate = req.query?.site_date ? String(req.query.site_date).trim() : null;

  const allEvents = eventsOf(req.db);
  const reviewsByEvent = new Map();
  for (const r of req.db.attendance_reviews || []) {
    if (!reviewsByEvent.has(r.event_id)) reviewsByEvent.set(r.event_id, []);
    reviewsByEvent.get(r.event_id).push(r);
  }

  let scopedEvents = allEvents;
  let assignedDispatchIds = null;

  if (actor.role === roles.TECHNICIAN) {
    scopedEvents = scopedEvents.filter((e) => e.technician_id === actor.id);
  } else if (actor.role === roles.SUPERVISOR) {
    assignedDispatchIds = new Set(
      (req.db.dispatch_cards || [])
        .filter((d) => isAssignedToDispatch(actor, d, req.db))
        .map((d) => d.id)
    );
    scopedEvents = scopedEvents.filter((e) => Boolean(e.dispatch_card_id) && assignedDispatchIds.has(e.dispatch_card_id));
  }

  if (qDispatch) scopedEvents = scopedEvents.filter((e) => e.dispatch_card_id === qDispatch);
  if (qTech && actor.role !== roles.TECHNICIAN) scopedEvents = scopedEvents.filter((e) => e.technician_id === qTech);
  if (qDate) scopedEvents = scopedEvents.filter((e) => e.site_date === qDate);

  const eventById = new Map(allEvents.map((e) => [e.id, e]));
  let sessions = deriveSessions(req.db, {
    nowMs,
    technicianId: actor.role === roles.TECHNICIAN ? actor.id : (qTech || undefined)
  });

  if (actor.role === roles.SUPERVISOR && assignedDispatchIds) {
    sessions = sessions.filter((s) => {
      const inDispatch = s.dispatch_card_id && assignedDispatchIds.has(s.dispatch_card_id);
      const outEvent = s.clock_out?.id ? eventById.get(s.clock_out.id) : null;
      const outDispatch = outEvent?.dispatch_card_id && assignedDispatchIds.has(outEvent.dispatch_card_id);
      return Boolean(inDispatch || outDispatch);
    });
  }
  if (qDispatch) {
    sessions = sessions.filter((s) => {
      const outEvent = s.clock_out?.id ? eventById.get(s.clock_out.id) : null;
      return s.dispatch_card_id === qDispatch || outEvent?.dispatch_card_id === qDispatch;
    });
  }
  if (qDate) {
    sessions = sessions.filter((s) => s.site_date === qDate);
  }

  const projectedEvents = [...scopedEvents]
    .sort((a, b) => b.seq - a.seq)
    .slice(0, 500)
    .map((event) => projectEvent(req.db, event, reviewsByEvent));

  const projectedSessions = [...sessions]
    .reverse()
    .slice(0, 200)
    .map((s) => {
      const revList = [
        ...(s.clock_in?.id ? (reviewsByEvent.get(s.clock_in.id) || []) : []),
        ...(s.clock_out?.id ? (reviewsByEvent.get(s.clock_out.id) || []) : [])
      ].map(sanitizeReview);
      return {
        technician_id: s.technician_id,
        technician_name: userName(req.db, s.technician_id),
        dispatch_card_id: s.dispatch_card_id || null,
        dispatch_number: dispatchNumber(req.db, s.dispatch_card_id),
        site_date: s.site_date,
        status: s.status,
        clock_in: s.clock_in,
        clock_out: s.clock_out,
        flags: s.flags,
        is_anomaly: s.status !== "closed" && s.status !== "open" ? true : s.flags.length > 0,
        reviews: revList,
        evidence_only: true
      };
    });

  let chain = null;
  if ([roles.ADMIN, roles.OPERATIONS].includes(actor.role)) {
    const verified = verifyChain(req.db);
    chain = { ok: verified.ok, count: verified.count, head: verified.head, problems_count: verified.problems.length };
  }

  res.set("Cache-Control", "no-store");
  return res.json({
    success: true,
    data: {
      events: projectedEvents,
      sessions: projectedSessions,
      ...(chain ? { chain } : {}),
      evidence_only: true
    }
  });
}

// POST /attendance/events/:id/review - Supervisor-only append-only review note on an assigned dispatch event.
export function reviewAttendanceEvent(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "reviewAttendanceSession");
  if (!attendanceEnabled()) return featureDisabled(res);

  const event = eventsOf(req.db).find((e) => e.id === req.params.id);
  if (!event) return res.status(404).json({ success: false, message: "Attendance event not found." });

  const dispatch = event.dispatch_card_id
    ? (req.db.dispatch_cards || []).find((card) => card.id === event.dispatch_card_id)
    : null;
  if (!dispatch || !isAssignedToDispatch(actor, dispatch, req.db)) {
    return res.status(403).json({ success: false, message: "You may review attendance only for dispatches assigned to you." });
  }

  if (!Array.isArray(req.db.attendance_reviews)) req.db.attendance_reviews = [];
  const nowIso = new Date(requestNowMs(req)).toISOString();
  const review = {
    id: req.store.id("arev"),
    event_id: event.id,
    technician_id: event.technician_id,
    dispatch_card_id: event.dispatch_card_id,
    status: req.body.status,
    note: req.body.note,
    reviewed_by: actor.id,
    reviewed_by_name: actor.name || null,
    reviewed_at: nowIso
  };
  req.db.attendance_reviews.push(review);
  req.store.audit(req.db, actor, "attendance_event", event.id, "ATTENDANCE_EVENT_REVIEWED", null, sanitizeReview(review));

  return res.status(201).json({ success: true, data: sanitizeReview(review) });
}

// GET /attendance/timesheet-evidence?dispatch_card_id=...&work_date=...&technician_id=...
// Supplies server-verified clock windows & event IDs as corroborating Timesheet evidence.
// Never converts elapsed time into worked/billable hours; worker confirmation & Supervisor approval remain mandatory.
export function getAttendanceTimesheetEvidence(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "viewAttendanceTimesheetEvidence");
  if (!attendanceEnabled()) return featureDisabled(res);

  const dispatchCardId = String(req.query?.dispatch_card_id || "").trim();
  const workDate = req.query?.work_date ? String(req.query.work_date).trim() : null;
  const reqTechId = req.query?.technician_id ? String(req.query.technician_id).trim() : null;

  if (!dispatchCardId) {
    return res.status(400).json({ success: false, message: "dispatch_card_id is required." });
  }
  const dispatch = (req.db.dispatch_cards || []).find((card) => card.id === dispatchCardId);
  if (!dispatch) {
    return res.status(404).json({ success: false, message: "Dispatch card not found." });
  }

  if (actor.role === roles.SALES) {
    if (!isDispatchInSalesPortfolio(dispatch, actor, req.db)) {
      return res.status(403).json({ success: false, message: "Sales may view attendance evidence only for dispatches in their portfolio." });
    }
  } else if (![roles.ADMIN, roles.OPERATIONS].includes(actor.role)) {
    if (!isAssignedToDispatch(actor, dispatch, req.db)) {
      return res.status(403).json({ success: false, message: "You may view attendance evidence only for assigned dispatches." });
    }
  }

  if (actor.role === roles.TECHNICIAN && reqTechId && reqTechId !== actor.id) {
    return res.status(403).json({ success: false, message: "A Technician may read only their own attendance evidence." });
  }

  const effectiveTechId = actor.role === roles.TECHNICIAN ? actor.id : (reqTechId || undefined);
  const nowMs = requestNowMs(req);
  const allEventsById = new Map(eventsOf(req.db).map((e) => [e.id, e]));

  const matching = deriveSessions(req.db, { nowMs, technicianId: effectiveTechId })
    .filter((s) => s.dispatch_card_id === dispatchCardId)
    .filter((s) => !workDate || s.site_date === workDate)
    .map((s) => {
      const inEv = s.clock_in?.id ? allEventsById.get(s.clock_in.id) : null;
      const outEv = s.clock_out?.id ? allEventsById.get(s.clock_out.id) : null;
      const inHhMm = inEv ? siteTimeHhMm(inEv.server_time) : null;
      const outHhMm = outEv ? siteTimeHhMm(outEv.server_time) : null;
      const sameSiteDay = inEv && outEv && siteDate(Date.parse(outEv.server_time)) === siteDate(Date.parse(inEv.server_time));
      const suggestedEnd = sameSiteDay && outHhMm && inHhMm && outHhMm > inHhMm ? outHhMm : null;
      const eventIds = [s.clock_in?.id, s.clock_out?.id].filter(Boolean);
      return {
        technician_id: s.technician_id,
        technician_name: userName(req.db, s.technician_id),
        site_date: s.site_date,
        status: s.status,
        clock_in: inEv ? { event_id: inEv.id, seq: inEv.seq, server_time: inEv.server_time, time_hhmm: inHhMm, capture_channel: inEv.capture_channel } : null,
        clock_out: outEv ? { event_id: outEv.id, seq: outEv.seq, server_time: outEv.server_time, time_hhmm: outHhMm, capture_channel: outEv.capture_channel } : null,
        suggested_start_time: inHhMm,
        suggested_end_time: suggestedEnd,
        flags: s.flags,
        event_ids: eventIds
      };
    });

  return res.json({
    success: true,
    data: {
      dispatch_card_id: dispatchCardId,
      dispatch_number: dispatch.dispatch_number || dispatch.id,
      work_date: workDate,
      // RATE-1: read-only. No breakdown is calculated from this field here or anywhere else.
      schedule_window: dispatch.schedule_window || null,
      evidence_only: true,
      auto_convert_hours: false,
      worker_confirmation_required: true,
      approval_required: true,
      sessions: matching
    }
  });
}

// GET /attendance/hours-proposal?dispatch_card_id=...&work_date=...&technician_id=...
// RATE-2A: a dark, read-only proposal only. Requires attendance enabled, an authorised
// actor (same scoping as the Timesheet-evidence endpoint), eligible CLOSED attendance
// evidence, and an Operations-owned dispatch schedule window (RATE-1) -- the absence of
// any of these produces a named exception and no proposal, never a guessed figure.
// Saves, alters or approves NOTHING: no Timesheet, worksheet, invoice, payroll, payment,
// rate, dispatch schedule, badge, PIN, attendance event, or clock session is touched here.
export function getAttendanceHoursProposal(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "viewAttendanceTimesheetEvidence");
  if (!attendanceEnabled()) return featureDisabled(res);

  const dispatchCardId = String(req.query?.dispatch_card_id || "").trim();
  const workDate = String(req.query?.work_date || "").trim();
  const reqTechId = req.query?.technician_id ? String(req.query.technician_id).trim() : null;

  if (!dispatchCardId) return res.status(400).json({ success: false, message: "dispatch_card_id is required." });
  if (!workDate) return res.status(400).json({ success: false, message: "work_date is required." });

  const dispatch = (req.db.dispatch_cards || []).find((card) => card.id === dispatchCardId);
  if (!dispatch) return res.status(404).json({ success: false, message: "Dispatch card not found." });

  if (actor.role === roles.SALES) {
    if (!isDispatchInSalesPortfolio(dispatch, actor, req.db)) {
      return res.status(403).json({ success: false, message: "Sales may view an hours proposal only for dispatches in their portfolio." });
    }
  } else if (![roles.ADMIN, roles.OPERATIONS].includes(actor.role)) {
    if (!isAssignedToDispatch(actor, dispatch, req.db)) {
      return res.status(403).json({ success: false, message: "You may view an hours proposal only for assigned dispatches." });
    }
  }
  if (actor.role === roles.TECHNICIAN && reqTechId && reqTechId !== actor.id) {
    return res.status(403).json({ success: false, message: "A Technician may read only their own hours proposal." });
  }

  const effectiveTechId = actor.role === roles.TECHNICIAN ? actor.id : reqTechId;
  if (!effectiveTechId) return res.status(400).json({ success: false, message: "technician_id is required." });

  const nowMs = requestNowMs(req);
  const sessions = deriveSessions(req.db, { nowMs, technicianId: effectiveTechId })
    .filter((s) => s.dispatch_card_id === dispatchCardId);

  const result = proposeHoursBreakdown({
    siteUtcOffsetMinutes: ATTENDANCE_POLICY.site_utc_offset_minutes,
    dispatchLocalDate: workDate,
    scheduleWindow: dispatch.schedule_window || null,
    sessions,
    // No holiday calendar exists (OD-05); no break has been entered at this stage (that is
    // RATE-2B's Timesheet-form concern); no correction infrastructure exists yet.
    publicHolidayStatus: "unknown",
    breakMinutes: null,
    breakConfirmed: false,
    corrections: []
  });

  res.set("Cache-Control", "no-store");
  return res.json({
    success: true,
    data: {
      dispatch_card_id: dispatchCardId,
      dispatch_number: dispatch.dispatch_number || dispatch.id,
      work_date: workDate,
      technician_id: effectiveTechId,
      status: result.status,
      proposed: result.proposed,
      exceptions: result.exceptions,
      basis: result.basis,
      proposal_only: true,
      auto_apply: false,
      approval_required: true
    }
  });
}
