// Release checks. Pure functions over supplied evidence: no network, no files, no clock except the injected `now`.
// A missing item is "blocked" (not evidenced), never a pass. A contradicting item is "fail".
import { findSecretLeaks } from "./redact.mjs";
import { normalizeApiBase } from "./config.mjs";
import { assessAdminOnboarding } from "./admin-onboarding.mjs";
import { validateBackendImageRef, validateFrontendRef } from "./rollback.mjs";

export const EVIDENCE_SCHEMA = "orac-release-evidence/1";
const SHA40 = /^[0-9a-f]{40}$/;
const FINGERPRINT = /^sha256:[0-9a-f]{16,64}$/;
const ISO = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) && !Number.isNaN(Date.parse(value));
const HOUR = 3600_000;
const text = (value) => typeof value === "string" && value.trim().length > 0;

const result = (id, gate, status, title, detail) => ({ id, gate, status, title, detail });

export function summarize(checks) {
  const gates = checks.filter((check) => check.gate);
  if (gates.some((check) => check.status === "fail")) return "FAIL";
  if (gates.some((check) => check.status === "blocked")) return "BLOCKED";
  return "PASS";
}

function problemsToResult(id, gate, title, problems, gaps, okDetail) {
  if (problems.length) return result(id, gate, "fail", title, problems.join(" "));
  if (gaps.length) return result(id, gate, "blocked", title, `Not evidenced: ${gaps.join("; ")}.`);
  return result(id, gate, "pass", title, okDetail);
}

export function runReleaseChecks({ evidence, config, target, candidateSha, now, options = {}, matrixValidation = null, gitHead = null }) {
  const other = target === "production" ? "staging" : "production";
  const env = config?.[target] ?? null;
  const otherEnv = config?.[other] ?? null;
  const maxEvidenceAge = (options.maxEvidenceAgeHours ?? 24) * HOUR;
  const maxSnapshotAge = (options.maxSnapshotAgeHours ?? 24) * HOUR;
  const fresh = (iso, limit) => ISO(iso) && Date.parse(iso) <= now.getTime() + 5 * 60_000 && now.getTime() - Date.parse(iso) <= limit;
  const checks = [];

  // ---- evidence file itself
  {
    const problems = [];
    if (evidence?.schema !== EVIDENCE_SCHEMA) problems.push(`schema must be ${EVIDENCE_SCHEMA}.`);
    if (evidence?.target !== target) problems.push(`Evidence is for "${evidence?.target}", but --target is "${target}".`);
    if (!fresh(evidence?.captured_at, maxEvidenceAge)) problems.push(`captured_at is missing, in the future or older than ${options.maxEvidenceAgeHours ?? 24} hours.`);
    if (config?.issues?.length) problems.push(...config.issues);
    checks.push(problemsToResult("evidence_file", true, "Evidence file is current and for this target", problems, [], "Schema, target and capture time are acceptable."));
  }
  {
    const leaks = findSecretLeaks(evidence);
    checks.push(leaks.length
      ? result("evidence_hygiene", true, "fail", "Evidence contains no secret values", `Secret-like content at ${leaks.map((l) => l.path).join(", ")} (${[...new Set(leaks.map((l) => l.reason))].join(", ")}). Values are not shown. Remove them and rotate anything real.`)
      : result("evidence_hygiene", true, "pass", "Evidence contains no secret values", "No secret-like values or secret-named fields with values."));
  }
  if (evidence?.synthetic === true) {
    checks.push(options.allowSynthetic
      ? result("synthetic_fixture", false, "warn", "Evidence is a synthetic fixture", "FICTIONAL FIXTURE RUN. This result says nothing about any real release.")
      : result("synthetic_fixture", true, "fail", "Evidence is not a synthetic fixture", "Evidence is marked synthetic. Pass --allow-synthetic only to exercise the tooling."));
  }

  // ---- candidate SHA
  {
    const problems = [];
    const gaps = [];
    if (!SHA40.test(candidateSha || "")) problems.push("--candidate-sha must be a 40-character lowercase SHA.");
    else if (evidence?.candidate?.sha !== candidateSha) problems.push(`Evidence candidate ${String(evidence?.candidate?.sha).slice(0, 7)} differs from --candidate-sha ${candidateSha.slice(0, 7)}.`);
    checks.push(problemsToResult("candidate_sha", true, "Candidate SHA is explicit and matches the evidence", problems, gaps, `Candidate ${candidateSha.slice(0, 7)} is stated once and matches.`));
  }
  {
    const ci = evidence?.ci?.backend;
    const problems = [];
    const gaps = [];
    if (!ci) gaps.push("no backend CI record");
    else {
      if (ci.sha !== candidateSha) problems.push(`Backend CI ran at ${String(ci.sha).slice(0, 7)}, not the candidate.`);
      if (ci.conclusion !== "success") problems.push(`Backend CI conclusion is "${ci.conclusion}".`);
      if (!text(ci.run_ref)) gaps.push("backend CI run_ref");
    }
    checks.push(problemsToResult("ci_backend", true, "Backend CI passed at the candidate SHA", problems, gaps, "Backend CI succeeded at the candidate."));
  }
  {
    const ci = evidence?.ci?.frontend;
    checks.push(!ci
      ? result("ci_frontend", false, "warn", "Frontend CI passed at the candidate SHA", "No frontend CI record supplied (not a gate).")
      : ci.sha === candidateSha && ci.conclusion === "success"
        ? result("ci_frontend", false, "pass", "Frontend CI passed at the candidate SHA", "Frontend CI succeeded at the candidate.")
        : result("ci_frontend", false, "warn", "Frontend CI passed at the candidate SHA", `Frontend CI record is ${ci.conclusion} at ${String(ci.sha).slice(0, 7)}.`));
  }
  checks.push(!evidence?.api?.commit
    ? result("candidate_api_commit", true, "blocked", "API release identity equals the candidate", "Not evidenced: api.commit (the commit the running API reports).")
    : evidence.api.commit === candidateSha
      ? result("candidate_api_commit", true, "pass", "API release identity equals the candidate", "The running API reports the candidate commit.")
      : result("candidate_api_commit", true, "fail", "API release identity equals the candidate", `The running API reports ${String(evidence.api.commit).slice(0, 7)}, not ${String(candidateSha).slice(0, 7)}.`));
  checks.push(!evidence?.frontend?.commit
    ? result("candidate_frontend_commit", true, "blocked", "Frontend bundle identity equals the candidate", "Not evidenced: frontend.commit (the build stamp of the served bundle). The API and portal bundle have separate release identities, so one cannot stand in for the other.")
    : evidence.frontend.commit === candidateSha
      ? result("candidate_frontend_commit", true, "pass", "Frontend bundle identity equals the candidate", "The served bundle reports the candidate commit.")
      : result("candidate_frontend_commit", true, "fail", "Frontend bundle identity equals the candidate", `The served bundle reports ${String(evidence.frontend.commit).slice(0, 7)}, not ${String(candidateSha).slice(0, 7)}.`));
  checks.push(gitHead
    ? gitHead === candidateSha
      ? result("candidate_git_head", true, "pass", "Local checkout HEAD equals the candidate", "git HEAD equals the candidate.")
      : result("candidate_git_head", true, "fail", "Local checkout HEAD equals the candidate", `git HEAD is ${gitHead.slice(0, 7)}.`)
    : result("candidate_git_head", false, "warn", "Local checkout HEAD equals the candidate", "Not checked. Run from the full checkout with --check-git."));

  // ---- Fly app, image, health
  {
    const problems = [];
    const gaps = [];
    if (!env) gaps.push(`no deploy file names the ${target} app`);
    else if (!evidence?.api?.app) gaps.push("api.app");
    else if (evidence.api.app !== env.app) problems.push(`api.app is "${evidence.api.app}" but the ${target} deploy file names "${env.app}"${otherEnv && evidence.api.app === otherEnv.app ? ` (that is the ${other} app)` : ""}.`);
    checks.push(problemsToResult("fly_app", true, "Fly app is the one this target means", problems, gaps, `Evidence names ${env?.app}.`));
  }
  {
    const problems = [];
    const gaps = [];
    const image = evidence?.api?.image;
    if (!image) gaps.push("api.image (running image from `flyctl status`)");
    else if (env && !validateBackendImageRef(image, env.app)) problems.push(`api.image is not a registry.fly.io/${env.app} reference.`);
    if (!evidence?.api?.expected_image) gaps.push("api.expected_image (image printed by the deploy)");
    else if (image && image !== evidence.api.expected_image) problems.push("Running image differs from the image the deploy produced.");
    if (!Number.isInteger(evidence?.api?.version) || evidence.api.version < 1) gaps.push("api.version (Fly release version)");
    checks.push(problemsToResult("fly_image", true, "Running Fly image matches the deployed image", problems, gaps, `Running image equals the deployed image (release v${evidence?.api?.version}).`));
  }
  {
    const problems = [];
    const gaps = [];
    const health = evidence?.api?.health;
    if (!health) gaps.push("api.health (GET /healthz result)");
    else {
      if (health.status_code !== 200) problems.push(`/healthz returned ${health.status_code}.`);
      if (health.body?.success !== true || health.body?.status !== "ok") problems.push("/healthz body is not {success:true,status:\"ok\"}.");
      const expectedDriver = env?.store_driver ?? "postgres";
      if (health.body?.store_driver !== expectedDriver) problems.push(`/healthz reports store_driver "${health.body?.store_driver}", expected "${expectedDriver}".`);
      if (!fresh(health.observed_at, maxEvidenceAge)) problems.push("Health observation is missing a current observed_at.");
    }
    const machines = evidence?.api?.machines;
    if (!machines) gaps.push("api.machines (started machines and passing checks)");
    else if (!(machines.started >= 1) || !(machines.checks_total >= 1) || machines.checks_passing !== machines.checks_total) problems.push(`Machines: ${machines.started} started, ${machines.checks_passing}/${machines.checks_total} checks passing.`);
    checks.push(problemsToResult("fly_health", true, "Fly health is passing", problems, gaps, `/healthz is 200 ok with the ${env?.store_driver ?? "postgres"} store and all Fly checks pass.${health?.source === "probe" ? " (observed by probe)" : ""}`));
  }

  // ---- frontend bundle target
  {
    const problems = [];
    const gaps = [];
    const expected = normalizeApiBase(options.expectApiBase) ?? env?.api_base ?? null;
    const observed = normalizeApiBase(evidence?.frontend?.api_base_url);
    if (!observed) gaps.push("frontend.api_base_url (API target baked into the served bundle)");
    else if (!expected) gaps.push("an expected API base (deploy file or --expect-api-base)");
    else if (observed !== expected) {
      problems.push(`Bundle targets ${observed} but ${target} expects ${expected}${otherEnv && observed === otherEnv.api_base ? ` (that is the ${other} API)` : ""}.`);
    }
    const hosts = evidence?.frontend?.api_hosts_in_bundle;
    if (Array.isArray(hosts) && otherEnv && hosts.includes(otherEnv.host)) problems.push(`The bundle also contains the ${other} API host ${otherEnv.host}.`);
    if (!Array.isArray(hosts)) gaps.push("frontend.api_hosts_in_bundle (use --probe --frontend-url to scan the served bundle)");
    if (!text(evidence?.frontend?.release_id)) gaps.push("frontend.release_id");
    checks.push(problemsToResult("frontend_api_target", true, "Frontend bundle targets this environment's API", problems, gaps, `Bundle targets ${expected} and contains no ${other} API host.`));
  }
  if (config?.frontend_blueprint_api_base) {
    const base = config.frontend_blueprint_api_base;
    const note = target === "production" && env
      ? base === env.api_base
        ? result("frontend_blueprint", false, "pass", "Committed frontend blueprint target", "render.yaml points at the production API, as expected for production.")
        : result("frontend_blueprint", false, "warn", "Committed frontend blueprint target", `render.yaml points at ${base}, not ${env.api_base}.`)
      : result("frontend_blueprint", false, "warn", "Committed frontend blueprint target", `render.yaml points at ${base}. A ${target} bundle must be built with its own API setting; the blueprint is not evidence for it.`);
    checks.push(note);
  }

  // ---- database separation
  {
    const problems = [];
    const gaps = [];
    const stagingDb = evidence?.databases?.staging;
    const productionDb = evidence?.databases?.production;
    for (const [name, db] of [["staging", stagingDb], ["production", productionDb]]) {
      if (!db) gaps.push(`databases.${name}`);
      else if (!FINGERPRINT.test(db.database_fingerprint || "") || !FINGERPRINT.test(db.host_fingerprint || "")) problems.push(`databases.${name} needs host_fingerprint and database_fingerprint (from --fingerprint-env).`);
    }
    let warn = null;
    if (!problems.length && !gaps.length) {
      if (stagingDb.database_fingerprint === productionDb.database_fingerprint) problems.push("Staging and production use the SAME database.");
      else if (stagingDb.host_fingerprint === productionDb.host_fingerprint) warn = "Staging and production are different databases on the same server or endpoint. Confirm a provider snapshot cannot cover both.";
    }
    const base = problemsToResult("database_separation", true, "Staging and production databases are separate", problems, gaps, "Database fingerprints differ.");
    checks.push(warn && base.status === "pass" ? { ...base, status: "warn", detail: warn } : { ...base, detail: base.status === "pass" ? `${base.detail} Fingerprints are operator-supplied: this checker cannot see which database the Fly app is actually using.` : base.detail });
  }

  // ---- production-only gates
  if (target !== "production") {
    for (const [id, title] of [["backup_restore", "Provider snapshot and restore evidence"], ["rollback_references", "Both rollback references recorded"], ["admin_onboarding", "Production Admin onboarding"]]) {
      checks.push(result(id, false, "n/a", title, "Production gate; not applicable to a staging target."));
    }
  } else {
    checks.push(backupCheck(evidence, now, maxSnapshotAge, fresh));
    checks.push(rollbackCheck(evidence, env, candidateSha, now));
    const admin = assessAdminOnboarding(evidence?.admin_onboarding, { now });
    checks.push(result("admin_onboarding", true, admin.status, "Production Admin onboarding (role Admin)", admin.detail));
  }

  // ---- 12-role matrix
  checks.push(...roleChecks(matrixValidation, options));
  return { checks, overall: summarize(checks) };
}

function backupCheck(evidence, now, maxSnapshotAge, fresh) {
  const title = "Approved provider snapshot and restore evidence";
  const backup = evidence?.backup;
  if (!backup) return result("backup_restore", true, "blocked", title, "Not evidenced: no backup section. No production backup or restore is claimed.");
  const problems = [];
  const gaps = [];
  const production = evidence?.databases?.production;
  const staging = evidence?.databases?.staging;
  if (!text(backup.provider)) gaps.push("backup.provider");
  if (!text(backup.snapshot_ref)) gaps.push("backup.snapshot_ref");
  if (backup.environment !== "production") problems.push("The snapshot is not recorded as a production snapshot.");
  if (production?.database_fingerprint && backup.database_fingerprint !== production.database_fingerprint) problems.push("The snapshot's database fingerprint differs from the production database.");
  const tables = Array.isArray(backup.tables_covered) ? backup.tables_covered : [];
  for (const table of ["store", "stored_files"]) if (!tables.includes(table)) problems.push(`The snapshot does not list the ${table} table (the backup must cover both store and stored_files).`);
  if (!ISO(backup.taken_at)) gaps.push("backup.taken_at");
  else if (!fresh(backup.taken_at, maxSnapshotAge)) problems.push(`The snapshot is older than the allowed window or dated in the future (taken ${backup.taken_at}).`);
  const approval = backup.approval;
  if (!approval || !text(approval.approved_by) || !text(approval.ref) || !ISO(approval.approved_at)) gaps.push("approval (approved_by, approved_at, ref)");
  else if (ISO(backup.taken_at) && (Date.parse(approval.approved_at) < Date.parse(backup.taken_at) || Date.parse(approval.approved_at) > now.getTime())) problems.push("Approval must come after the snapshot and not be in the future.");
  const restore = backup.restore_test;
  if (!restore || restore.performed !== true) gaps.push("a restore test into a separate database (restore_test.performed)");
  else {
    if (!FINGERPRINT.test(restore.target_fingerprint || "")) gaps.push("restore_test.target_fingerprint");
    else if (restore.target_fingerprint === production?.database_fingerprint) problems.push("The restore target is the production database. Restore into a new, separate database.");
    else if (restore.target_fingerprint === staging?.database_fingerprint) problems.push("The restore target is the staging database. Restore into a new, disposable database.");
    if (!text(restore.verified_by) || !text(restore.evidence_ref)) gaps.push("restore_test.verified_by and evidence_ref");
    if (!ISO(restore.restored_at) || (ISO(backup.taken_at) && Date.parse(restore.restored_at) < Date.parse(backup.taken_at)) || Date.parse(restore.restored_at) > now.getTime()) gaps.push("restore_test.restored_at after the snapshot and not in the future");
    for (const table of ["store", "stored_files"]) {
      const counts = restore.row_counts?.[table];
      if (!counts || !Number.isInteger(counts.source) || !Number.isInteger(counts.restored)) gaps.push(`restore_test.row_counts.${table}`);
      else if (counts.source !== counts.restored) problems.push(`Restored ${table} rows (${counts.restored}) differ from the source (${counts.source}).`);
    }
  }
  return problemsToResult("backup_restore", true, title, problems, gaps, "Approved snapshot covers store and stored_files, is recent, and was restored into a separate database with matching row counts (supplied evidence; not independently observed).");
}

function rollbackCheck(evidence, env, candidateSha, now) {
  const title = "Both rollback references recorded";
  const rollback = evidence?.rollback;
  const problems = [];
  const gaps = [];
  const backend = rollback?.backend_image;
  const frontend = rollback?.frontend;
  if (!backend) gaps.push("rollback.backend_image");
  else if (!env || !validateBackendImageRef(backend.ref, env.app)) problems.push(`The backend rollback image is not a registry.fly.io/${env?.app ?? "<app>"} reference.`);
  else {
    if (backend.ref === evidence?.api?.image || backend.ref === evidence?.api?.expected_image) problems.push("The backend rollback image is the image being released, so it would roll back to itself.");
    if (!ISO(backend.recorded_at) || Date.parse(backend.recorded_at) > now.getTime()) gaps.push("rollback.backend_image.recorded_at");
  }
  if (!frontend) gaps.push("rollback.frontend");
  else if (!validateFrontendRef(frontend.kind, frontend.ref)) problems.push("The frontend rollback reference must be a 40-character commit or a deploy id.");
  else {
    if (frontend.kind === "commit" && frontend.ref === candidateSha) problems.push("The frontend rollback commit is the candidate itself.");
    if (!ISO(frontend.recorded_at) || Date.parse(frontend.recorded_at) > now.getTime()) gaps.push("rollback.frontend.recorded_at");
  }
  return problemsToResult("rollback_references", true, title, problems, gaps, "Backend image and frontend references are recorded and differ from the candidate. Recorded only: no rollback was exercised.");
}

function roleChecks(validation, options) {
  const gateProvenance = Boolean(options.requireProvenance);
  const gateWorkflow = Boolean(options.requireFullWorkflows);
  if (!validation) {
    return [
      result("role_read_refusal", true, "blocked", "12-role sign-in/read/refusal evidence", "Not evidenced: no --matrix supplied."),
      result("role_workflow", gateWorkflow, "blocked", "12-role full workflow completion", "Not evidenced: no --matrix supplied.")
    ];
  }
  const out = [];
  if (!validation.ok) {
    out.push(result("role_matrix_valid", true, "fail", "Role matrix is well formed", validation.errors.slice(0, 8).join(" ") + (validation.errors.length > 8 ? ` (+${validation.errors.length - 8} more)` : "")));
  } else out.push(result("role_matrix_valid", true, "pass", "Role matrix is well formed", "All 12 roles present, provenance fields valid."));
  const totals = validation.totals;
  const failed = validation.roles.filter((r) => r.read_refusal.effective === "failed").map((r) => r.role);
  const notPassed = validation.roles.filter((r) => r.read_refusal.effective !== "passed" && r.read_refusal.effective !== "failed").map((r) => `${r.role} (${r.read_refusal.effective})`);
  out.push(failed.length
    ? result("role_read_refusal", true, "fail", "12-role sign-in/read/refusal evidence", `Failed: ${failed.join(", ")}.`)
    : notPassed.length
      ? result("role_read_refusal", true, "blocked", "12-role sign-in/read/refusal evidence", `${totals.read_refusal_passed} of 12 passed on this candidate. Not passed: ${notPassed.join(", ")}.`)
      : result("role_read_refusal", true, "pass", "12-role sign-in/read/refusal evidence", "All 12 roles passed sign-in, one permitted read and one refusal at the candidate. This is a scoped check, not workflow completion."));
  const weak = validation.roles.filter((r) => r.read_refusal.provenance !== "verified" || (["passed", "partial"].includes(r.workflow.status) && r.workflow.provenance !== "verified"));
  out.push(weak.length
    ? result("role_provenance", gateProvenance, gateProvenance ? "blocked" : "warn", "Screenshot provenance is hash-verified", `${weak.length} of 12 roles lack hash-verified screenshots (attested or declared only). Use --evidence-dir to verify files; --require-provenance makes this a gate.`)
    : result("role_provenance", gateProvenance, "pass", "Screenshot provenance is hash-verified", "Every recorded result has hash-verified screenshots."));
  const incomplete = validation.roles.filter((r) => r.workflow.effective !== "passed").map((r) => `${r.role}${r.workflow.defined ? "" : " (no agreed definition)"}`);
  out.push(incomplete.length
    ? result("role_workflow", gateWorkflow, gateWorkflow ? "blocked" : "warn", "12-role full workflow completion", `${totals.workflow_passed} of 12 completed a full workflow; ${totals.workflow_defined} roles have an agreed definition. Not complete: ${incomplete.join(", ")}.`)
    : result("role_workflow", gateWorkflow, "pass", "12-role full workflow completion", "All 12 roles completed a full workflow."));
  return out;
}
