// Subscription point for code OUTSIDE src/attendance/ that must react to a saved clock event.
//
// The attendance module records evidence only and imports no Timesheet, payroll, billing or review code (guarded by
// attendanceFoundations.test.js). Brian's mine-site model still needs a Supervisor kiosk clock-in to start the day's
// draft Timesheet, so the dependency is inverted: the Timesheet side subscribes here, once, in router.js.
//
// A hook runs inside the same request as the clock event, after the event is appended and before the response. If a
// hook throws, the request fails and the store is not saved, so an event is never recorded without its draft.
// A hook returns null or { data, suppressTimesheetPrefill }: `data` fields are added to the clock response.
const hooks = new Set();

export function onClockEvent(hook) {
  hooks.add(hook);
  return () => hooks.delete(hook);
}

// phase: "saved" (a new event was just appended) or "replayed" (a retry of an event saved earlier; must not write).
export function runClockEventHooks(context) {
  const outcome = { data: {}, suppressTimesheetPrefill: false };
  for (const hook of hooks) {
    const result = hook(context);
    if (!result) continue;
    Object.assign(outcome.data, result.data || {});
    if (result.suppressTimesheetPrefill) outcome.suppressTimesheetPrefill = true;
  }
  return outcome;
}
