import { requirePermission } from "../permissions.js";

// RATE-1: an explicit, Operations-only, local shift time window on a dispatch.
// Additive only -- the existing scheduled_start/scheduled_end DATE fields are
// never read or written here. Nothing in this file calculates hours,
// classifies overtime, or touches attendance, billing, payroll, the Sales
// worksheet register, a Finance draft, V5, or any legacy rated entry.
//
// crosses_midnight is ALWAYS derived here, never accepted from the caller
// (the schema does not even have a field for it). start_time === end_time is
// refused outright -- never treated as a zero-length or a 24-hour shift.
function getActor(req) {
  return (req.db.users || []).find((user) => user.id === req.user?.id) || null;
}

function fail(res, status, message) {
  return res.status(status).json({ success: false, message });
}

export const setDispatchScheduleWindow = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "manageDispatchScheduleWindow");

  const dispatch = (req.db.dispatch_cards || []).find((item) => item.id === req.params.id);
  if (!dispatch) return fail(res, 404, "Dispatch card not found.");

  const { start_time, end_time } = req.body;
  const before = dispatch.schedule_window ? { ...dispatch.schedule_window } : null;
  const now = new Date().toISOString();

  if (start_time === undefined && end_time === undefined) {
    // Both omitted: clear the window. Existing scheduled_start/scheduled_end are untouched.
    dispatch.schedule_window = null;
    req.store.audit(req.db, actor, "dispatch_card", dispatch.id, "DISPATCH_SCHEDULE_WINDOW_CLEARED", before, null);
    return res.json({ success: true, data: { schedule_window: null } });
  }
  if (start_time === undefined || end_time === undefined) {
    return fail(res, 400, "start_time and end_time must be set together; omit both to clear the window.");
  }
  if (start_time === end_time) {
    return fail(res, 400, "start_time and end_time cannot be identical.");
  }

  // The only valid next-day case: end strictly earlier than start on the 24-hour clock.
  const crosses_midnight = end_time < start_time;

  const schedule_window = {
    start_time,
    end_time,
    crosses_midnight,
    set_by: before ? dispatch.schedule_window.set_by : actor.id,
    set_at: before ? dispatch.schedule_window.set_at : now,
    updated_by: before ? actor.id : null,
    updated_at: before ? now : null
  };
  dispatch.schedule_window = schedule_window;
  req.store.audit(req.db, actor, "dispatch_card", dispatch.id, before ? "DISPATCH_SCHEDULE_WINDOW_UPDATED" : "DISPATCH_SCHEDULE_WINDOW_SET", before, schedule_window);
  return res.json({ success: true, data: { schedule_window } });
};
