// Supervisor evidence checklist (Markdown, printed). Every box is left unticked: the supervisor ticks it.
import { WORKFLOW_DEFINITIONS } from "./roles.mjs";

const cell = (value) => String(value ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
const levelText = {
  verified: "hash-verified",
  declared: "declared, file not checked",
  attested: "attested, no artefact",
  none: "NO EVIDENCE"
};

function evidenceRows(entries, evidenceDirGiven, errorsForRole) {
  const rows = [];
  for (const entry of entries) {
    if (entry.kind === "screenshot") {
      const broken = errorsForRole.some((message) => message.includes(entry.id ?? "screenshot"));
      const state = broken ? "INVALID, see errors" : evidenceDirGiven ? "hash-verified" : levelText.declared;
      rows.push(`| ${cell(entry.id)} | ${cell(entry.step)} | ${cell(entry.file)} | \`${cell(String(entry.sha256).slice(0, 12))}\` | ${cell(entry.captured_at)} | ${cell(entry.captured_by)} | ${state} |`);
    } else if (entry.kind === "attestation") {
      rows.push(`| (attestation) | ${cell(entry.step ?? "")} | none | none | ${cell(entry.attested_at ?? "undated")} | ${cell(entry.attested_by)} | ${levelText.attested}; source ${cell(entry.source)} |`);
    }
  }
  return rows;
}

export function renderChecklist({ validation, matrix, candidateSha, matrixSha256 = null, evidenceDirGiven = false, now = new Date() }) {
  const out = [];
  out.push("# ORAC staging role evidence checklist", "");
  out.push(`- Generated: ${now.toISOString()} (print only; this document records nothing and approves nothing)`);
  out.push(`- Environment: ${matrix.environment}`);
  out.push(`- Candidate SHA under review: \`${candidateSha}\``);
  out.push(`- Evidence recorded at SHA: \`${matrix.candidate_sha}\`${validation.stale ? "  **STALE: differs from the candidate**" : ""}`);
  if (matrixSha256) out.push(`- Matrix file sha256: \`${matrixSha256}\``);
  out.push(`- Screenshot files: ${evidenceDirGiven ? "checked against an evidence directory (existence, image type and sha256)" : "NOT checked; hashes are declared only"}`);
  out.push(`- Validation: ${validation.errors.length ? `${validation.errors.length} error(s), see below` : "no structural errors"}`);
  if (matrix.synthetic) out.push("- **SYNTHETIC FIXTURE: fictional data, not evidence for any release.**");
  out.push("");
  const totals = validation.totals;
  if (totals) {
    out.push("## Summary", "");
    out.push(`Sign-in/read/refusal passed: ${totals.read_refusal_passed} of ${totals.roles}. Full workflow passed: ${totals.workflow_passed} of ${totals.roles} (${totals.workflow_defined} roles have an agreed workflow definition). These are separate results.`, "");
    out.push("| Role | Sign-in | Permitted read | Refusal | Read/refusal evidence | Full workflow | Workflow evidence |");
    out.push("| --- | --- | --- | --- | --- | --- | --- |");
    for (const r of validation.roles) {
      const rr = r.read_refusal;
      const wf = r.workflow;
      out.push(`| ${cell(r.role)} | ${rr.signin} | ${rr.permitted_read} | ${rr.refusal} | ${levelText[rr.provenance]} | ${wf.defined ? wf.effective : `${wf.effective} (no agreed definition)`} | ${levelText[wf.provenance]} |`);
    }
    out.push("");
  }
  if (validation.errors.length) {
    out.push("## Errors to fix before this checklist is relied on", "", ...validation.errors.map((e) => `- ${e}`), "");
  }
  if (validation.warnings.length) {
    out.push("## Warnings", "", ...validation.warnings.map((w) => `- ${w}`), "");
  }
  out.push("## Per role", "");
  validation.roles.forEach((r, index) => {
    out.push(`### ${index + 1}. ${r.role}`, "");
    out.push(`Account alias: ${cell(r.account_alias)}`, "");
    out.push("**Sign-in, one permitted read, one permission refusal** (scoped check, not a workflow)", "");
    out.push(`- [ ] Sign-in: recorded ${r.read_refusal.signin}`);
    out.push(`- [ ] Permitted read: recorded ${r.read_refusal.permitted_read}`);
    out.push(`- [ ] Refusal: recorded ${r.read_refusal.refusal}`, "");
    const rrRows = evidenceRows(r.read_refusal.evidence, evidenceDirGiven, validation.errors.filter((e) => e.startsWith(r.role)));
    if (rrRows.length) out.push("| Evidence | Step | File | sha256 | Captured | By | Provenance |", "| --- | --- | --- | --- | --- | --- | --- |", ...rrRows, "");
    else out.push("No evidence entries recorded.", "");
    out.push("**Full workflow completion**", "");
    if (r.workflow.defined) out.push(`- Definition: ${r.workflow.definition}`);
    else out.push("- Definition: NONE AGREED. A company decision is needed on what counts as full workflow completion for this role.");
    out.push(`- [ ] Workflow: recorded ${r.workflow.effective}`, "");
    const wfRows = evidenceRows(r.workflow.evidence, evidenceDirGiven, validation.errors.filter((e) => e.startsWith(r.role)));
    if (wfRows.length) out.push("| Evidence | Step | File | sha256 | Captured | By | Provenance |", "| --- | --- | --- | --- | --- | --- | --- |", ...wfRows, "");
    out.push(`- [ ] Supervisor viewed the evidence above. Name: ______________ Date: ____________`, "");
  });
  const undefinedRoles = validation.roles.filter((r) => !WORKFLOW_DEFINITIONS[r.role]).map((r) => r.role);
  out.push("## Not covered by this checklist", "");
  out.push("- No production backup or restore is claimed here. It needs approved provider evidence checked by the release checker.");
  out.push("- No real account invitation is claimed here. Production Admin onboarding is reported by the release checker.");
  out.push("- Management escalation still needs a hosted fictional office with an independent approver (reported in HANDOFF.md, not covered by these 12 roles).");
  if (undefinedRoles.length) out.push(`- Full workflow has no agreed definition for: ${undefinedRoles.join(", ")}.`);
  out.push("", "## Supervisor sign-off", "", "- [ ] I reviewed the evidence above. Name: ______________ Date: ____________", "");
  return out.join("\n");
}
