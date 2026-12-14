import { z } from "zod";

// PIN fields are validated for FORMAT in the handlers (validatePinFormat), never here, so a rejected PIN is never
// echoed into an error message and the exact-six-digits rule lives in one place (policy.js).
const reason = z.string().trim().min(3, "A reason of at least 3 characters is required").max(200, "Reason cannot exceed 200 characters");

export const IssueAttendanceBadgeSchema = z.object({
  technician_id: z.string().min(1, "Technician is required").max(100),
  valid_days: z.number().int("Valid days must be a whole number").min(1, "Valid days must be at least 1").max(365, "Valid days cannot exceed 365").optional()
});

export const WithdrawAttendanceBadgeSchema = z.object({ reason });

export const SetAttendancePinSchema = z.object({
  pin: z.string().max(32, "Invalid PIN"),
  current_pin: z.string().max(32, "Invalid PIN").optional()
});

export const ClearAttendancePinSchema = z.object({ reason });

// U1: accountless-worker kiosk PIN-enrolment challenge. The code and the pin are format-checked in the
// handler (never echoed), same discipline as the PIN schemas above.
export const IssueAttendancePinEnrolmentChallengeSchema = z.object({
  technician_id: z.string().min(1, "Technician is required").max(100)
});

export const RevokeAttendancePinEnrolmentChallengeSchema = z.object({ reason });

export const RedeemAttendancePinEnrolmentChallengeSchema = z.object({
  technician_id: z.string().min(1, "Technician is required").max(100),
  badge_token: z.string().min(1, "Badge is required").max(128, "Badge not accepted"),
  code: z.string().min(1, "Enrolment code is required").max(128, "Enrolment code not accepted"),
  pin: z.string().max(32, "Invalid PIN")
});

// Clock action body. No time, sequence, hash, channel, hours or location field exists: zod strips anything extra.
// The PIN is format-checked in the handler (never echoed). client_event_id is the retry-safe UUID v4 the event store uses.
// The worker is identified by EITHER the scanned card/badge code OR, at a Supervisor's kiosk only, the printed
// Staff ID typed when the QR cannot be scanned. Exactly one of the two must be sent.
const oneCredential = (body) => Boolean(body.badge_token) !== Boolean(body.staff_id);
const ONE_CREDENTIAL = { message: "Scan the card or type the printed Staff ID (one of the two)." };

export const ClockActionSchema = z.object({
  badge_token: z.string().min(1, "Badge is required").max(128, "Badge not accepted").optional(),
  staff_id: z.string().trim().min(1, "Staff ID is required").max(20, "Staff ID not accepted").optional(),
  pin: z.string().max(32, "Invalid PIN"),
  client_event_id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i, "client_event_id must be a UUID version 4"),
  dispatch_card_id: z.string().trim().min(1).max(100).optional()
}).refine(oneCredential, ONE_CREDENTIAL);

// Supervisor kiosk "who is this?" check before the Technician types their PIN. No PIN, so no PIN attempt is used.
export const KioskIdentifySchema = z.object({
  badge_token: z.string().min(1).max(128, "Badge not accepted").optional(),
  staff_id: z.string().trim().min(1).max(20, "Staff ID not accepted").optional(),
  dispatch_card_id: z.string().trim().min(1, "Choose the Job Card first").max(100)
}).refine(oneCredential, ONE_CREDENTIAL);

export const AttendanceReviewSchema = z.object({
  status: z.enum(["acknowledged", "exception_noted", "resolved"]),
  note: reason
});
