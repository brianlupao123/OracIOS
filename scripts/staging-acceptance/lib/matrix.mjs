// 12-role evidence matrix. Sign-in / one permitted read / one refusal is a scoped check and is recorded
// separately from full workflow completion. Neither is inferred from the other.
import { findSecretLeaks } from "../../release-verification/lib/redact.mjs";
import { checkAttestation, checkScreenshot } from "./provenance.mjs";
import { READ_REFUSAL_STEPS, ROLE_NAMES, WORKFLOW_DEFINITIONS, workflowDefinition } from "./roles.mjs";

export const MATRIX_SCHEMA = "orac-role-evidence/1";
const STEP_STATUS = ["passed", "failed", "not_run"];
const WORKFLOW_STATUS = ["passed", "failed", "partial", "not_run"];
const SHA40 = /^[0-9a-f]{40}$/;
const RANK = { none: 0, attested: 1, declared: 2, verified: 3 };

export function emptyMatrixTemplate(candidateSha = "<40-character candidate SHA>") {
  const roles = {};
  for (const role of ROLE_NAMES) {
    roles[role] = {
      account_alias: "<fictional staging account alias, never an email>",
      read_refusal: { signin: "not_run", permitted_read: "not_run", refusal: "not_run", evidence: [] },
      workflow: { status: "not_run", scenario: workflowDefinition(role) ? "fictional-client-job" : null, evidence: [] }
    };
  }
  return { schema: MATRIX_SCHEMA, environment: "staging", candidate_sha: candidateSha, api_build: "<API build/version label>", roles };
}

function minLevel(levels) {
  return levels.reduce((low, level) => (RANK[level] < RANK[low] ? level : low), "verified");
}

function entryLevel(entry, result) {
  if (entry.kind === "attestation") return "attested";
  return result?.verified ? "verified" : "declared";
}

export function validateMatrix(matrix, { candidateSha, environment = "staging", now = new Date(), evidenceDir = null } = {}) {
  const errors = [];
  const warnings = [];
  if (!matrix || typeof matrix !== "object" || Array.isArray(matrix)) {
    return { ok: false, errors: ["The matrix is not a JSON object."], warnings, stale: false, roles: [], totals: null };
  }
  if (matrix.schema !== MATRIX_SCHEMA) errors.push(`schema must be ${MATRIX_SCHEMA}`);
  if (matrix.environment !== environment) errors.push(`environment must be "${environment}"`);
  if (!SHA40.test(matrix.candidate_sha || "")) errors.push("candidate_sha must be a 40-character lowercase SHA");
  for (const leak of findSecretLeaks(matrix)) errors.push(`secret-like content at ${leak.path} (${leak.reason}); remove it and rotate if it was real`);
  const stale = SHA40.test(matrix.candidate_sha || "") && SHA40.test(candidateSha || "") && matrix.candidate_sha !== candidateSha;
  if (stale) warnings.push(`Evidence was recorded at ${matrix.candidate_sha.slice(0, 7)}, not the candidate ${candidateSha.slice(0, 7)}: every result is stale until re-run.`);
  const roleRecords = matrix.roles && typeof matrix.roles === "object" ? matrix.roles : {};
  for (const key of Object.keys(roleRecords)) if (!ROLE_NAMES.includes(key)) errors.push(`"${key}" is not one of the 12 ORAC roles (there is no Super Admin privilege)`);
  const roles = [];
  for (const role of ROLE_NAMES) {
    const record = roleRecords[role];
    if (!record) {
      errors.push(`${role}: role is missing from the matrix`);
      continue;
    }
    const issues = [];
    const ctx = { role, candidateSha: matrix.candidate_sha, environment, now, evidenceDir };
    const handle = (entries, where) => {
      const levels = new Map();
      if (!Array.isArray(entries)) {
        issues.push(`${where}: evidence must be a list`);
        return levels;
      }
      entries.forEach((entry, i) => {
        let result = null;
        if (entry?.kind === "screenshot") {
          result = checkScreenshot(entry, ctx);
          issues.push(...result.errors);
        } else if (entry?.kind === "attestation") {
          issues.push(...checkAttestation(entry, role));
        } else {
          issues.push(`${role} ${where}[${i}]: kind must be screenshot or attestation`);
          return;
        }
        const step = entry.step ?? "*";
        const level = entryLevel(entry, result);
        const failed = result && result.errors.length;
        if (!failed) levels.set(step, [...(levels.get(step) ?? []), level]);
      });
      return levels;
    };
    // sign-in / read / refusal
    const rr = record.read_refusal ?? {};
    const steps = {};
    for (const step of READ_REFUSAL_STEPS) {
      steps[step] = rr[step];
      if (!STEP_STATUS.includes(rr[step])) issues.push(`${role}: read_refusal.${step} must be one of ${STEP_STATUS.join(", ")}`);
    }
    const values = READ_REFUSAL_STEPS.map((step) => steps[step]);
    const rrStatus = values.includes("failed") ? "failed" : values.every((v) => v === "passed") ? "passed" : values.every((v) => v === "not_run") ? "not_run" : "partial";
    const rrLevels = handle(rr.evidence, "read_refusal.evidence");
    const stepLevels = READ_REFUSAL_STEPS.filter((step) => steps[step] === "passed").map((step) => {
      const found = [...(rrLevels.get(step) ?? []), ...(rrLevels.get("*") ?? [])];
      return found.length ? found.reduce((high, level) => (RANK[level] > RANK[high] ? level : high), "none") : "none";
    });
    const rrProvenance = stepLevels.length ? minLevel(stepLevels) : "none";
    // workflow
    const wf = record.workflow ?? {};
    if (!WORKFLOW_STATUS.includes(wf.status)) issues.push(`${role}: workflow.status must be one of ${WORKFLOW_STATUS.join(", ")}`);
    const wfLevels = handle(wf.evidence, "workflow.evidence");
    const wfEntries = [...wfLevels.values()].flat();
    const wfProvenance = wf.status === "passed" || wf.status === "partial" ? (wfEntries.length ? minLevel(wfEntries) : "none") : "none";
    const defined = Boolean(WORKFLOW_DEFINITIONS[role]);
    if (wf.status === "passed" && !defined) warnings.push(`${role}: workflow is marked passed but no agreed definition of full workflow exists for this role.`);
    if (rrStatus === "passed" && rrProvenance === "none") warnings.push(`${role}: read/refusal is marked passed with no evidence entry for some step.`);
    if (wf.status === "passed" && wfProvenance === "none") warnings.push(`${role}: workflow is marked passed with no evidence entry.`);
    for (const issue of issues) errors.push(issue);
    roles.push({
      role,
      account_alias: record.account_alias ?? null,
      read_refusal: { ...steps, status: rrStatus, effective: stale ? "stale" : rrStatus, provenance: rrProvenance, evidence: Array.isArray(rr.evidence) ? rr.evidence : [] },
      workflow: { status: wf.status, effective: stale ? "stale" : wf.status, defined, definition: workflowDefinition(role), provenance: wfProvenance, scenario: wf.scenario ?? null, evidence: Array.isArray(wf.evidence) ? wf.evidence : [] }
    });
  }
  const totals = {
    roles: roles.length,
    read_refusal_passed: roles.filter((r) => r.read_refusal.effective === "passed").length,
    workflow_passed: roles.filter((r) => r.workflow.effective === "passed").length,
    workflow_defined: roles.filter((r) => r.workflow.defined).length,
    read_refusal_verified: roles.filter((r) => r.read_refusal.provenance === "verified").length,
    workflow_verified: roles.filter((r) => r.workflow.provenance === "verified").length
  };
  return { ok: errors.length === 0, errors: [...new Set(errors)], warnings: [...new Set(warnings)], stale, roles, totals };
}
