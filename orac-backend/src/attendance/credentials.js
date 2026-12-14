import { createHash } from "node:crypto";
import { STAFF_CARD_CODE, staffCardDay } from "../staffCardAssets.js";
import { verifyBadgeToken } from "./badge.js";
import { verifyPin, lockRemainingSeconds, registerPinFailure, registerPinSuccess } from "./pin.js";
import { normalizeTypedStaffId } from "../workerRef.js";

// The ONE place that decides "is this badge + PIN good?". Clock actions (and nothing else) call it.
//
// Uniform refusals: an unreadable, forged, expired, withdrawn or unknown badge, an inactive technician and a wrong
// PIN all return the same code and message, so the answer does not say which part was wrong. Only a badge that
// is genuinely valid can reach the "PIN not set" or "PIN locked" answers (the holder needs those to act).
//
// A wrong PIN changes stored state (attempt counter / lock). The caller MUST set req.persistOnFailure = true when
// `persist` is true, because persistenceMiddleware otherwise discards the write of a non-2xx response and the
// counter would never advance.
export const INVALID = { ok: false, status: 403, code: "ATTENDANCE_CREDENTIALS_INVALID", message: "Badge or PIN not accepted.", persist: false };

function resolveClockCredential(db, badgeToken, nowMs) {
  const cardCode = typeof badgeToken === "string" ? badgeToken.trim().toUpperCase() : "";
  if (STAFF_CARD_CODE.test(cardCode)) {
    const row = (db.staff_id_card_assets || []).find(card => card.issued?.code === cardCode);
    if (!row || !(Date.parse(row.issued.attendance_expires_at) > nowMs)) return null;
    if (row.issued.expires_on && row.issued.expires_on < staffCardDay(new Date(nowMs))) return null;
    const digest = createHash("sha256").update(cardCode).digest("hex");
    return { id: "staff-card-" + digest, technician_id: row.user_id };
  }

  const token = verifyBadgeToken(badgeToken, nowMs);
  if (!token.ok) return null;
  const badge = (db.attendance_badges || []).find(row => row.id === token.badgeId);
  return badge?.status === "active" && Date.parse(badge.expires_at) > nowMs ? badge : null;
}

// Printed Staff ID typed at a Supervisor's kiosk because the QR could not be scanned. The number is printed on the
// card, so it is not a secret: it only says WHO, and the Technician's PIN still has to prove it. It stands in for
// the card, so the worker must currently hold an issued, attendance-enabled, unexpired card; reissuing or
// disabling the card or the account therefore stops the typed number too. Former references kept as aliases
// (previous_worker_refs) still resolve, so a renumbered worker's old printed card keeps working until reissued.
function resolveTypedStaffId(db, staffId, nowMs) {
  const ref = normalizeTypedStaffId(staffId);
  if (!ref) return null;
  const user = (db.users || []).find((candidate) => candidate.worker_ref === ref || (candidate.previous_worker_refs || []).includes(ref));
  if (!user) return null;
  const card = (db.staff_id_card_assets || []).find((row) => row.user_id === user.id);
  if (!card?.issued || !(Date.parse(card.issued.attendance_expires_at) > nowMs)) return null;
  if (card.issued.expires_on && card.issued.expires_on < staffCardDay(new Date(nowMs))) return null;
  const digest = createHash("sha256").update(ref).digest("hex");
  return { id: "staff-id-" + digest, technician_id: user.id, typed: true };
}

// Who a card, badge or typed Staff ID points at, WITHOUT a PIN. Used by the PIN check below and by the
// Supervisor's read-only "check worker" step, which never touches PIN counters.
export function resolveAttendanceCredential(db, { badgeToken, staffId }, nowMs) {
  return staffId ? resolveTypedStaffId(db, staffId, nowMs) : resolveClockCredential(db, badgeToken, nowMs);
}

export async function authenticateBadgeAndPin(db, { badgeToken, staffId, pin, expectedTechnicianId }, nowMs) {
  const badge = resolveAttendanceCredential(db, { badgeToken, staffId }, nowMs);
  // A worker must not be able to spend PIN attempts for somebody else's card.
  if (!badge || (expectedTechnicianId && badge.technician_id !== expectedTechnicianId)) return INVALID;
  const technician = (db.users || []).find((user) => user.id === badge.technician_id);
  if (!technician || technician.is_active === false || technician.role !== "Technician") return INVALID;

  const credential = (db.attendance_pin_credentials || []).find((row) => row.technician_id === technician.id);
  if (!credential) {
    return { ok: false, status: 409, code: "ATTENDANCE_PIN_NOT_SET", message: "This technician has not set an attendance PIN yet.", persist: false };
  }
  const remaining = lockRemainingSeconds(credential, nowMs);
  if (remaining > 0) {
    return { ok: false, status: 423, code: "ATTENDANCE_PIN_LOCKED", message: "PIN entry is locked for this badge. Try again later or ask Operations to reset the PIN.", retry_after_seconds: remaining, persist: false };
  }
  if (credential.locked_until) credential.locked_until = null; // a finished lock is cleared; counter already restarted

  if (!(await verifyPin(credential, technician.id, pin))) {
    const outcome = registerPinFailure(credential, nowMs);
    if (outcome.locked) {
      return { ok: false, status: 423, code: "ATTENDANCE_PIN_LOCKED", message: "Too many wrong PINs. PIN entry is locked for this badge.", retry_after_seconds: lockRemainingSeconds(credential, nowMs), persist: true, technician, failure: "locked" };
    }
    return { ok: false, status: 403, code: INVALID.code, message: INVALID.message, attempts_remaining: outcome.attemptsRemaining, persist: true, technician, failure: "wrong_pin" };
  }
  registerPinSuccess(credential);
  return { ok: true, technician, badge, credential };
}
