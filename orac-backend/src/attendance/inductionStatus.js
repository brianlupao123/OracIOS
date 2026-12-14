// Mine induction at the Supervisor kiosk. ONE function, used by both the read-only "check worker" step and the clock
// action, so the screen and the recorded outcome can never disagree, and both judge the induction at the same moment
// (the time of the check or clock action, not the Job Card's scheduled start).
//
// Policy (proposed default, pending Brian and HSE): ADVISORY for attendance. A missing, expired or medically
// uncleared induction never refuses a clock action, because the clock event is the evidence that the person was on
// site. It is shown as an "induction exception", returned with the clock result, and recorded on the day's draft
// Timesheet so the reviewer sees it before approval. Making it BLOCK clocking is a separate owner decision; it would
// be enforced here, server-side, for both paths.
import { checkMineInductionGate } from "../services/expiryWatcherService.js";

export function jobCardMineSite(db, dispatch) {
  const quote = (db.quotes || []).find((item) => item.id === dispatch?.quotation_id) || null;
  return dispatch?.mine_site || quote?.mine_site || quote?.site_location || dispatch?.site_id || "";
}

const REASONS = Object.freeze({
  MINE_INDUCTION_MISSING: "No induction is on file for this site.",
  MEDICAL_FITNESS_FAILED: "Medical fitness clearance is missing for this site.",
  MINE_INDUCTION_EXPIRED: "The induction for this site has expired."
});

export function attendanceInductionStatus(db, technicianId, dispatch, nowMs) {
  const site = jobCardMineSite(db, dispatch);
  if (!site) return { status: "NOT_APPLICABLE", code: null, reason: null, message: "No mine site is recorded on this Job Card." };
  const gate = checkMineInductionGate(db.mine_site_inductions || [], technicianId, site, new Date(nowMs).toISOString());
  if (gate.allowed) return { status: "PASSED", code: null, reason: null, message: "Induction and medical clearance are current for this site." };
  const reason = REASONS[gate.code] || "The induction for this site could not be confirmed.";
  return {
    status: "EXCEPTION", code: gate.code, reason,
    message: `Induction exception: ${reason} Clocking is still recorded, and the exception is flagged on the day's Timesheet for review.`
  };
}
