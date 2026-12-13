// Printable Staff ID Card for a Staff-ID-eligible record (see workerRef.js's isStaffIdEligible).
//
// Deliberately plain HTML, not a server-generated PDF: the live codebase has no production
// Chromium/PDF-from-HTML wiring today (confirmed against the current controlledQuoteModel/
// sendControlledPdf path, which uses the dedicated byte-level pdfGenerator.js writer, not HTML).
// A styled, print-stylesheet HTML page lets an operator print-to-PDF from the browser without
// introducing a new server-side rendering dependency for a one-card-at-a-time use case.
//
// Shows name, role and the Staff ID (worker_ref) only. The legacy Technician payroll
// employee_code is never printed here, so the two identifiers can never be confused on the
// physical card itself — employee_code remains visible only in the ordinary admin user views.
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

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

export function renderStaffIdCardHtml(model) {
  const issuedLabel = model.last_issued_at ? new Date(model.last_issued_at).toLocaleDateString("en-ZA", { year: "numeric", month: "short", day: "numeric" }) : "—";
  const reissueLine = model.reissue_count > 0
    ? `<div class="reissue">Reissued ${model.reissue_count} time${model.reissue_count === 1 ? "" : "s"} · last ${escapeHtml(issuedLabel)}</div>`
    : `<div class="reissue">Issued ${escapeHtml(issuedLabel)}</div>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>ORAC Staff ID — ${escapeHtml(model.name)}</title>
<style>
  @page { size: 85.6mm 54mm; margin: 0; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: Arial, Helvetica, sans-serif; background: #e5e7eb; }
  .card {
    width: 85.6mm; height: 54mm; margin: 8mm auto; padding: 4mm 5mm;
    background: linear-gradient(135deg, #0f172a, #1e3a5f); color: #fff;
    border-radius: 3mm; display: flex; flex-direction: column; justify-content: space-between;
  }
  .org { font-size: 2.6mm; letter-spacing: 0.5mm; text-transform: uppercase; opacity: 0.8; }
  .name { font-size: 5mm; font-weight: 700; margin-top: 2mm; }
  .role { font-size: 3mm; opacity: 0.85; }
  .trade { font-size: 2.6mm; opacity: 0.7; }
  .staffid-label { font-size: 2.4mm; letter-spacing: 0.4mm; text-transform: uppercase; opacity: 0.7; margin-top: 3mm; }
  .staffid-value { font-size: 4.4mm; font-weight: 700; letter-spacing: 0.3mm; font-family: "Courier New", monospace; }
  .reissue { font-size: 2.2mm; opacity: 0.6; margin-top: 2mm; }
  @media print { body { background: #fff; } .card { margin: 0; box-shadow: none; } }
</style>
</head>
<body>
  <div class="card">
    <div>
      <div class="org">ORAC Systems — Staff ID</div>
      <div class="name">${escapeHtml(model.name)}</div>
      <div class="role">${escapeHtml(model.role)}</div>
      ${model.trade ? `<div class="trade">${escapeHtml(model.trade)}</div>` : ""}
    </div>
    <div>
      <div class="staffid-label">ORAC Staff ID (not a payroll number)</div>
      <div class="staffid-value">${escapeHtml(model.staff_id)}</div>
      ${reissueLine}
    </div>
  </div>
</body>
</html>`;
}
