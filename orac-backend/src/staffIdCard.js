// Staff ID card model and issue/reissue idempotency.
import { createHash } from "node:crypto";
import { WORKER_REF_RE, isStaffIdEligible } from "./workerRef.js";

// Scopes for the issue/reissue idempotency records below — same persistent-key mechanism
// already used for POST /api/leads (src/idempotency.js), reused rather than re-invented.
export const STAFF_ID_CARD_ISSUE_SCOPE = "POST /api/admin/users/:id/staff-id-card/issue";
export const STAFF_ID_CARD_REISSUE_SCOPE = "POST /api/admin/users/:id/staff-id-card/reissue";

// SHA-256 over [scope, userId]. There is no varying request body for issue/reissue — the only
// thing that could make a replayed key invalid is pointing it at a different person, so that is
// the only thing the hash needs to capture, matching leadRequestHash's own conflict-detection role.
export function staffIdEventRequestHash(scope, userId) {
  return createHash("sha256").update(JSON.stringify([scope, userId])).digest("hex");
}

function validIssueDate(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
}

export function lastStaffIdCardIssueDate(user) {
  const initial = validIssueDate(user?.staff_id_card_issued_at);
  const latest = validIssueDate(user?.staff_id_card_last_issued_at);
  // Earlier records can carry a recorded reissue without the separate first-issue field.
  const hasReissue = Number.isInteger(user?.staff_id_card_reissue_count) && user.staff_id_card_reissue_count > 0;
  return (initial || hasReissue) ? (latest || initial) : null;
}

export function buildStaffIdCardModel(user) {
  if (!isStaffIdEligible(user)) return null;
  if (typeof user.worker_ref !== "string" || !WORKER_REF_RE.test(user.worker_ref)) return null;
  const lastIssuedAt = lastStaffIdCardIssueDate(user);
  if (!lastIssuedAt) return null;
  return {
    id: user.id,
    name: user.name || "",
    role: user.role || (user.worker_type ? "Technician" : ""),
    trade: user.trade || null,
    staff_id: user.worker_ref,
    reissue_count: Number.isInteger(user.staff_id_card_reissue_count) ? user.staff_id_card_reissue_count : 0,
    last_issued_at: lastIssuedAt
  };
}

export { renderStaffIdCardHtml } from "./staffCardPrint.js";
