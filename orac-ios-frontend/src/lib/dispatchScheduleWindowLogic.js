// RATE-1: pure validation for the dispatch schedule-window form, kept out of
// the .jsx component so it can be unit-tested without a DOM/JSX renderer,
// matching the existing timesheetFormLogic.js pattern. The server independently
// re-derives and re-validates; this is client-side guidance only.
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function validateScheduleWindowInput(startTime, endTime) {
  if (!TIME_RE.test(startTime || "") || !TIME_RE.test(endTime || "")) {
    return { valid: false, error: "Both times must be HH:MM, 24-hour." };
  }
  if (startTime === endTime) {
    return { valid: false, error: "Start and end time cannot be identical." };
  }
  return { valid: true, error: null, crosses_midnight: endTime < startTime };
}
