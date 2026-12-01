import { z } from "zod";

// RATE-1: local shift time-of-day, HH:MM, 24-hour. Kept in its own schema file
// so this additive, Operations-only control never touches the shared
// schemas.js or the attendance module's own schemas.js.
const TimeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time must be HH:MM, 24-hour");

// Both fields together set a window; both omitted clears it. Exactly one of
// the two is never valid -- enforced in the controller, not here, so the
// refusal message can name which field is missing.
export const SetDispatchScheduleWindowSchema = z.object({
  start_time: TimeOfDay.optional(),
  end_time: TimeOfDay.optional()
}).strict();
