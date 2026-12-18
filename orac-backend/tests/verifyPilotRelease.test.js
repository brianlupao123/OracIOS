// Release checker tests. All fixtures are synthetic and fictional; nothing here touches a network service,
// a database, Fly, or a real account. The loopback HTTP server only serves canned text to the probe code.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseArgs, UsageError } from "../../scripts/release-verification/lib/args.mjs";
import { assessAdminOnboarding, renderAdminRunbook } from "../../scripts/release-verification/lib/admin-onboarding.mjs";
import { runReleaseChecks } from "../../scripts/release-verification/lib/checks.mjs";
import { environmentsFromConfig, loadRepoConfig, parseFlyToml, parseRenderYaml } from "../../scripts/release-verification/lib/config.mjs";
import { main } from "../../scripts/release-verification/lib/cli.mjs";
import { fingerprintDatabaseUrl, fingerprintFromEnv } from "../../scripts/release-verification/lib/fingerprint.mjs";
import { probeFrontendBundle, probeHealth } from "../../scripts/release-verification/lib/probe.mjs";
import { findSecretLeaks, redactText } from "../../scripts/release-verification/lib/redact.mjs";
import { buildRollbackPlan, renderRollbackPlan } from "../../scripts/release-verification/lib/rollback.mjs";
import { buildReleaseEvidence } from "../../scripts/release-verification/lib/synthetic.mjs";
import { validateMatrix } from "../../scripts/staging-acceptance/lib/matrix.mjs";
import { SYNTHETIC, buildSyntheticMatrix } from "../../scripts/staging-acceptance/lib/synthetic.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const C = SYNTHETIC.candidate;
const NOW = new Date(SYNTHETIC.now);

const FLY = (app, min) => `# comment app = "decoy"\napp = "${app}"\nprimary_region = "jnb"\n[env]\n  STORE_DRIVER = "postgres"\n[http_service]\n  min_machines_running = ${min}\n[checks]\n  [checks.health]\n    path = "/healthz"\n`;
const config = environmentsFromConfig({
  productionToml: FLY("orac-operations-api", 0),
  stagingToml: FLY("orac-operations-api-staging", 1),
  renderYaml: "services:\n  - type: web\n    envVars:\n      - key: VITE_API_BASE_URL\n        value: https://orac-operations-api.fly.dev/api\n"
});
const matrixOk = () => validateMatrix(buildSyntheticMatrix(), { candidateSha: C, now: NOW });
const run = (variant, { mutate, options = {}, target, matrix = matrixOk(), candidateSha = C, gitHead = null } = {}) => {
  const evidence = buildReleaseEvidence(variant);
  mutate?.(evidence);
  return runReleaseChecks({ evidence, config, target: target ?? evidence.target, candidateSha, now: NOW, options: { allowSynthetic: true, ...options }, matrixValidation: matrix, gitHead });
};
const status = (outcome, id) => outcome.checks.find((check) => check.id === id)?.status;

// ---------------------------------------------------------------- config
test("deploy files are read for app names; comments are ignored", () => {
  assert.equal(config.production.app, "orac-operations-api");
  assert.equal(config.staging.app, "orac-operations-api-staging");
  assert.equal(config.production.api_base, "https://orac-operations-api.fly.dev/api");
  assert.equal(config.staging.min_machines_running, 1);
  assert.equal(config.frontend_blueprint_api_base, "https://orac-operations-api.fly.dev/api");
  assert.deepEqual(config.issues, []);
  assert.equal(parseRenderYaml("nothing here").api_base_url, null);
  assert.equal(parseFlyToml("app = \"x\"").min_machines_running, null);
});

test("the same app in both deploy files is reported", () => {
  const same = environmentsFromConfig({ productionToml: FLY("one", 0), stagingToml: FLY("one", 1), renderYaml: null });
  assert.match(same.issues.join(" "), /same Fly app/);
});

test("the committed deploy files, when present, keep staging and production apart", () => {
  const real = loadRepoConfig(repoRoot);
  if (!real.production || !real.staging) return; // partial checkout
  assert.notEqual(real.production.app, real.staging.app);
  assert.deepEqual(real.issues, []);
});

// ---------------------------------------------------------------- release checks
test("synthetic staging and production passes reach PASS only when flagged synthetic", () => {
  assert.equal(run("staging.pass").overall, "PASS");
  assert.equal(run("production.pass").overall, "PASS");
  const refused = run("staging.pass", { options: { allowSynthetic: false } });
  assert.equal(refused.overall, "FAIL");
  assert.equal(status(refused, "synthetic_fixture"), "fail");
});

test("production backup and onboarding gates do not apply to a staging target", () => {
  const outcome = run("staging.pass");
  for (const id of ["backup_restore", "rollback_references", "admin_onboarding"]) assert.equal(status(outcome, id), "n/a");
});

test("blocked production fixture: missing evidence is BLOCKED, never PASS", () => {
  const outcome = run("production.blocked");
  assert.equal(outcome.overall, "BLOCKED");
  assert.equal(status(outcome, "backup_restore"), "blocked");
  assert.equal(status(outcome, "admin_onboarding"), "blocked");
  assert.equal(status(outcome, "rollback_references"), "pass");
  const text = outcome.checks.map((check) => check.detail).join(" ");
  assert.match(text, /No production backup or restore is claimed/);
  assert.match(text, /real account invitation has not been performed/);
});

test("failing production fixture fails every contradicted check", () => {
  const outcome = run("production.fail");
  assert.equal(outcome.overall, "FAIL");
  for (const id of ["candidate_frontend_commit", "fly_image", "fly_health", "frontend_api_target", "database_separation", "backup_restore", "rollback_references", "admin_onboarding"]) {
    assert.equal(status(outcome, id), "fail", id);
  }
  assert.match(outcome.checks.find((c) => c.id === "admin_onboarding").detail, /no Super Admin privilege/);
  assert.match(outcome.checks.find((c) => c.id === "frontend_api_target").detail, /that is the staging API/);
  assert.match(outcome.checks.find((c) => c.id === "backup_restore").detail, /stored_files/);
});

test("candidate SHA must be explicit and equal across CI, API and bundle", () => {
  const other = "1".repeat(40);
  const outcome = run("staging.pass", { candidateSha: other, matrix: validateMatrix(buildSyntheticMatrix(), { candidateSha: other, now: NOW }) });
  assert.equal(outcome.overall, "FAIL");
  for (const id of ["candidate_sha", "ci_backend", "candidate_api_commit", "candidate_frontend_commit"]) assert.notEqual(status(outcome, id), "pass", id);
  assert.equal(status(run("staging.pass", { candidateSha: "not-a-sha" }), "candidate_sha"), "fail");
  assert.equal(status(run("staging.pass", { mutate: (e) => { delete e.frontend.commit; } }), "candidate_frontend_commit"), "blocked");
  assert.equal(status(run("staging.pass", { mutate: (e) => { e.ci.backend.conclusion = "failure"; } }), "ci_backend"), "fail");
  assert.equal(status(run("staging.pass", { mutate: (e) => { delete e.ci.backend; } }), "ci_backend"), "blocked");
});

test("local git HEAD is compared only when supplied", () => {
  assert.equal(status(run("staging.pass"), "candidate_git_head"), "warn");
  assert.equal(status(run("staging.pass", { gitHead: C }), "candidate_git_head"), "pass");
  assert.equal(status(run("staging.pass", { gitHead: "2".repeat(40) }), "candidate_git_head"), "fail");
});

test("target and app must agree with the deploy files", () => {
  assert.equal(status(run("staging.pass", { target: "production" }), "evidence_file"), "fail");
  assert.equal(status(run("staging.pass", { mutate: (e) => { e.api.app = "orac-operations-api"; } }), "fly_app"), "fail");
  assert.match(run("staging.pass", { mutate: (e) => { e.api.app = "orac-operations-api"; } }).checks.find((c) => c.id === "fly_app").detail, /production app/);
});

test("stale evidence fails", () => {
  assert.equal(status(run("staging.pass", { mutate: (e) => { e.captured_at = "2026-12-10T00:00:00Z"; } }), "evidence_file"), "fail");
  assert.equal(status(run("staging.pass", { mutate: (e) => { e.captured_at = "2026-12-19T00:00:00Z"; } }), "evidence_file"), "fail");
});

test("Fly image: wrong app, unequal to deploy output, or missing is not a pass", () => {
  assert.equal(status(run("production.pass", { mutate: (e) => { e.api.image = "registry.fly.io/other-app:deployment-1"; } }), "fly_image"), "fail");
  assert.equal(status(run("production.pass", { mutate: (e) => { e.api.image += "x"; } }), "fly_image"), "fail");
  assert.equal(status(run("production.pass", { mutate: (e) => { delete e.api.expected_image; } }), "fly_image"), "blocked");
});

test("Fly health: status, body, store driver and machine checks", () => {
  assert.equal(status(run("staging.pass", { mutate: (e) => { e.api.health.body.store_driver = "json"; } }), "fly_health"), "fail");
  assert.equal(status(run("staging.pass", { mutate: (e) => { e.api.health.body.status = "degraded"; } }), "fly_health"), "fail");
  assert.equal(status(run("staging.pass", { mutate: (e) => { e.api.machines.checks_passing = 0; } }), "fly_health"), "fail");
  assert.equal(status(run("staging.pass", { mutate: (e) => { delete e.api.health; } }), "fly_health"), "blocked");
});

test("frontend bundle must target this environment's API only", () => {
  assert.equal(status(run("staging.pass", { mutate: (e) => { e.frontend.api_base_url = "https://orac-operations-api.fly.dev/api/"; } }), "frontend_api_target"), "fail");
  assert.equal(status(run("staging.pass", { mutate: (e) => { e.frontend.api_hosts_in_bundle.push("orac-operations-api.fly.dev"); } }), "frontend_api_target"), "fail");
  assert.equal(status(run("staging.pass", { mutate: (e) => { delete e.frontend.api_hosts_in_bundle; } }), "frontend_api_target"), "blocked");
  assert.equal(status(run("staging.pass", { options: { expectApiBase: "https://orac-operations-api-staging.fly.dev/api/" } }), "frontend_api_target"), "pass");
  // The committed blueprint names the production API, so it is never evidence for a staging bundle.
  assert.equal(status(run("staging.pass"), "frontend_blueprint"), "warn");
  assert.equal(status(run("production.pass"), "frontend_blueprint"), "pass");
});

test("database separation: same database fails, same server warns, missing blocks", () => {
  assert.equal(status(run("staging.pass", { mutate: (e) => { e.databases.staging = { ...e.databases.production }; } }), "database_separation"), "fail");
  const sameServer = run("staging.pass", { mutate: (e) => { e.databases.staging.host_fingerprint = e.databases.production.host_fingerprint; } });
  assert.equal(status(sameServer, "database_separation"), "warn");
  assert.equal(sameServer.overall, "PASS");
  assert.equal(status(run("staging.pass", { mutate: (e) => { delete e.databases.production; } }), "database_separation"), "blocked");
  assert.equal(status(run("staging.pass", { mutate: (e) => { e.databases.staging.database_fingerprint = "postgres://x"; } }), "database_separation"), "fail");
});

test("snapshot and restore evidence", () => {
  const backup = (mutate) => status(run("production.pass", { mutate: (e) => mutate(e.backup, e) }), "backup_restore");
  assert.equal(backup(() => {}), "pass");
  assert.equal(backup((b) => { b.restore_test.performed = false; }), "blocked");
  assert.equal(backup((b) => { delete b.approval; }), "blocked");
  assert.equal(backup((b) => { b.snapshot_ref = ""; }), "blocked");
  assert.equal(backup((b) => { b.restore_test.target_fingerprint = "sha256:bbbbbbbbbbbbbbbb"; }), "fail");
  assert.equal(backup((b) => { b.restore_test.target_fingerprint = "sha256:aaaaaaaaaaaaaaaa"; }), "fail");
  assert.equal(backup((b) => { b.restore_test.row_counts.stored_files.restored = 11; }), "fail");
  assert.equal(backup((b) => { b.approval.approved_at = "2026-12-18T06:00:00Z"; }), "fail");
  assert.equal(backup((b) => { b.database_fingerprint = "sha256:aaaaaaaaaaaaaaaa"; }), "fail");
  assert.equal(backup((b) => { b.environment = "staging"; }), "fail");
  assert.equal(backup((b) => { b.taken_at = "2026-12-17T08:00:00Z"; }), "fail");
  assert.equal(status(run("production.pass", { options: { maxSnapshotAgeHours: 72 }, mutate: (e) => { e.backup.taken_at = "2026-12-17T08:00:00Z"; e.backup.approval.approved_at = "2026-12-17T09:00:00Z"; e.backup.restore_test.restored_at = "2026-12-17T10:00:00Z"; } }), "backup_restore"), "pass");
});

test("both rollback references are required and must not point at the candidate", () => {
  const rb = (mutate) => status(run("production.pass", { mutate: (e) => mutate(e.rollback, e) }), "rollback_references");
  assert.equal(rb(() => {}), "pass");
  assert.equal(rb((r) => { delete r.frontend; }), "blocked");
  assert.equal(rb((r) => { delete r.backend_image; }), "blocked");
  assert.equal(rb((r) => { r.frontend.ref = C; }), "fail");
  assert.equal(rb((r) => { r.frontend.ref = "main"; }), "fail");
  assert.equal(rb((r) => { r.backend_image.ref = "registry.fly.io/orac-operations-api-staging:deployment-1"; }), "fail");
  assert.equal(rb((r, e) => { r.backend_image.ref = e.api.image; }), "fail");
  assert.equal(rb((r) => { r.frontend = { kind: "deploy_id", ref: "dpl_fictional_0001", recorded_at: "2026-12-18T06:05:00Z" }; }), "pass");
});

// ---------------------------------------------------------------- admin onboarding
test("Admin onboarding reports Admin, never Super Admin, and never claims an invitation that has not happened", () => {
  const good = buildReleaseEvidence("production.pass").admin_onboarding;
  assert.equal(assessAdminOnboarding(good, { now: NOW }).status, "pass");
  const amend = (change) => { const copy = structuredClone(good); change(copy); return assessAdminOnboarding(copy, { now: NOW }); };
  assert.equal(assessAdminOnboarding(undefined, { now: NOW }).status, "blocked");
  assert.equal(amend((s) => { s.requested_role = "Super Admin"; }).status, "fail");
  assert.match(amend((s) => { s.requested_role = "Super Admin"; }).detail, /no Super Admin privilege/);
  assert.equal(amend((s) => { s.requested_role = "Management"; }).status, "fail");
  assert.equal(amend((s) => { s.setup_flow = { status: "not_started" }; }).status, "blocked");
  assert.equal(amend((s) => { s.setup_flow = { status: "link_issued" }; }).status, "blocked");
  assert.equal(amend((s) => { s.setup_flow.password_set_by = "operator"; }).status, "fail");
  assert.equal(amend((s) => { s.post_setup.observed_role = "Management"; }).status, "fail");
  assert.equal(amend((s) => { s.post_setup.observed_active = false; }).status, "fail");
  assert.equal(amend((s) => { s.post_setup.active_admin_count_after = 0; }).status, "fail");
  assert.equal(amend((s) => { delete s.preflight; }).status, "blocked");
  assert.equal(amend((s) => { s.preflight.active_admin_count_before = 0; }).status, "fail");
  assert.equal(amend((s) => { s.setup_flow.completed_at = "2026-12-19T00:00:00Z"; }).status, "blocked");
});

test("Admin runbook is print-only and creates no extra role or password handling", () => {
  const text = renderAdminRunbook();
  assert.match(text, /print only/i);
  assert.match(text, /Do not create or request a Super Admin/);
  assert.match(text, /inspect-admin-access\.js/);
  assert.match(text, /chooses their own password/);
  assert.equal(findSecretLeaks(text).length, 0);
});

// ---------------------------------------------------------------- secrets
test("secret-like evidence fails and is never echoed", () => {
  const leaked = "postgres://svc_user:hunter2hunter2@db.example.invalid/orac";
  const outcome = run("staging.pass", { mutate: (e) => { e.note = leaked; e.api.jwt_secret = "abcdef123456"; } });
  assert.equal(status(outcome, "evidence_hygiene"), "fail");
  assert.doesNotMatch(JSON.stringify(outcome), /hunter2|abcdef123456/);
  assert.match(outcome.checks.find((c) => c.id === "evidence_hygiene").detail, /\$\.note/);
  assert.equal(redactText(`x ${leaked} y`).includes("hunter2"), false);
  assert.equal(findSecretLeaks({ checks_passing: 1, secrets_present: ["JWT_SECRET"], token_ref: "run-1", password_set_by: "account_owner" }).length, 0);
  assert.ok(findSecretLeaks({ Authorization: "Bearer abcdefghijklmnopqrstuvwxyz" }).length >= 1);
});

test("arguments never accept secrets", () => {
  const spec = { flags: ["json"], options: ["evidence", "target"] };
  assert.throws(() => parseArgs(["--password", "x"], spec), UsageError);
  assert.throws(() => parseArgs(["--api-token=abc"], spec), /never accepted/);
  assert.throws(() => parseArgs(["--evidence", "postgres://u:p@h/d"], spec), /looks like a secret/);
  assert.throws(() => parseArgs(["--unknown"], spec), /Unknown option/);
  assert.throws(() => parseArgs(["--evidence"], spec), /needs a value/);
  assert.deepEqual(parseArgs(["--target=staging", "--json"], spec).values, { target: "staging" });
});

test("database fingerprints identify a database without revealing it", () => {
  const direct = fingerprintDatabaseUrl("postgres://svc:pw-1@ep-fictional-1.example.invalid:5432/orac");
  const pooled = fingerprintDatabaseUrl("postgresql://svc:pw-1@ep-fictional-1-pooler.example.invalid/orac?sslmode=require");
  assert.deepEqual(pooled, direct);
  assert.notEqual(fingerprintDatabaseUrl("postgres://svc:pw-1@ep-fictional-1.example.invalid/other").database_fingerprint, direct.database_fingerprint);
  assert.equal(fingerprintDatabaseUrl("postgres://svc:pw-1@ep-fictional-1.example.invalid/other").host_fingerprint, direct.host_fingerprint);
  assert.doesNotMatch(JSON.stringify(direct), /fictional|pw-1|orac/);
  assert.throws(() => fingerprintFromEnv("lowercase"), /NAME/);
  assert.throws(() => fingerprintFromEnv("FICTIONAL_DB_URL", {}), /not set/);
  assert.throws(() => fingerprintFromEnv("FICTIONAL_DB_URL", { FICTIONAL_DB_URL: "not a url pw-1" }), (error) => !/pw-1/.test(error.message));
});

// ---------------------------------------------------------------- rollback (print-only)
test("rollback plan prints reviewable commands with explicit app and config", () => {
  const evidence = buildReleaseEvidence("production.pass");
  const plan = buildRollbackPlan({ target: "production", config, backendImage: evidence.rollback.backend_image.ref, frontendRef: evidence.rollback.frontend.ref, frontendKind: "commit" });
  const text = renderRollbackPlan(plan);
  assert.deepEqual(plan.problems, []);
  assert.match(text, /PRINT ONLY: nothing below has been executed/);
  assert.match(text, /flyctl deploy -c fly\.toml -a orac-operations-api --image registry\.fly\.io\/orac-operations-api:deployment-01FICTIONAL000000000074/);
  assert.match(text, /\[MUTATING\]/);
  assert.match(text, /DECISION GATE/);
  assert.match(text, /flyctl secrets import -a orac-operations-api/);
  assert.match(text, /default_transaction_read_only=on/);
  assert.match(text, /store_rows/);
  assert.match(text, /stored_files/);
  assert.equal(findSecretLeaks(text).length, 0);
  const staging = renderRollbackPlan(buildRollbackPlan({ target: "staging", config, backendImage: "registry.fly.io/orac-operations-api-staging:deployment-1", frontendRef: "dpl_fictional_0001", frontendKind: "deploy_id" }));
  assert.match(staging, /-c fly\.staging\.toml -a orac-operations-api-staging/);
  assert.doesNotMatch(staging, /-a orac-operations-api --image/);
});

test("rollback plan refuses to print unvalidated references", () => {
  const injected = renderRollbackPlan(buildRollbackPlan({ target: "production", config, backendImage: "registry.fly.io/orac-operations-api:x; rm -rf /", frontendRef: "abc$(whoami)", frontendKind: "commit" }));
  assert.doesNotMatch(injected, /rm -rf|whoami/);
  assert.match(injected, /Cannot be run as printed/);
  assert.match(injected, /<MISSING:/);
  const wrongApp = renderRollbackPlan(buildRollbackPlan({ target: "production", config, backendImage: "registry.fly.io/orac-operations-api-staging:deployment-1", frontendRef: C, frontendKind: "commit" }));
  assert.match(wrongApp, /<MISSING:/);
  assert.throws(() => buildRollbackPlan({ target: "production", config: { production: null }, backendImage: "x" }), /No deploy file/);
});

// ---------------------------------------------------------------- CLI
function capture() {
  const lines = [];
  const errors = [];
  return { lines, errors, io: { stdout: (line) => lines.push(line), stderr: (line) => errors.push(line), config, now: NOW, fetch: () => { throw new Error("network must not be used"); } } };
}
const fixturePath = (name) => path.join(repoRoot, "scripts", "release-verification", "fixtures", name);
const matrixPath = path.join(repoRoot, "scripts", "staging-acceptance", "fixtures", "role-matrix.pass.synthetic.json");
const baseArgs = (target, fixture) => ["--target", target, "--candidate-sha", C, "--evidence", fixturePath(fixture), "--matrix", matrixPath, "--now", SYNTHETIC.now, "--allow-synthetic"];

test("CLI exit codes: PASS 0, FAIL 1, BLOCKED 2, usage 64", async () => {
  const exitFor = async (args) => { const c = capture(); return { code: await main(args, c.io), out: c.lines.join("\n"), err: c.errors.join("\n") }; };
  const pass = await exitFor(baseArgs("production", "production.pass.synthetic.json"));
  assert.equal(pass.code, 0);
  assert.match(pass.out, /OVERALL: PASS/);
  assert.match(pass.out, /SYNTHETIC FIXTURE RUN/);
  assert.match(pass.out, /no network, nothing written/);
  assert.equal((await exitFor(baseArgs("production", "production.fail.synthetic.json"))).code, 1);
  const blocked = await exitFor(baseArgs("production", "production.blocked.synthetic.json"));
  assert.equal(blocked.code, 2);
  assert.match(blocked.out, /Not claimed by this tool: a production backup or restore, a real account invitation/);
  assert.equal((await exitFor([])).code, 0);
  assert.equal((await exitFor(["--target", "staging"])).code, 64);
  assert.equal((await exitFor(["--target", "production", "--candidate-sha", "abc", "--evidence", "x"])).code, 64);
  assert.equal((await exitFor(["--target", "staging", "--candidate-sha", C, "--evidence", "/nonexistent.json"])).code, 64);
  assert.equal((await exitFor(["--password", "x"])).code, 64);
  assert.equal((await exitFor(["--target", "dev", "--candidate-sha", C])).code, 64);
});

test("CLI JSON output lists every check and omits secrets", async () => {
  const c = capture();
  const code = await main([...baseArgs("staging", "staging.pass.synthetic.json"), "--json"], c.io);
  const report = JSON.parse(c.lines.join("\n"));
  assert.equal(code, 0);
  assert.equal(report.overall, "PASS");
  assert.equal(report.synthetic, true);
  assert.ok(report.checks.length >= 15);
});

test("without --probe the CLI never touches the network", async () => {
  const c = capture();
  await main(baseArgs("staging", "staging.pass.synthetic.json"), c.io); // fetch throws if called
  assert.equal(c.errors.length, 0);
});

test("a blank evidence template can never pass", async () => {
  for (const target of ["staging", "production"]) {
    const c = capture();
    await main(["--target", target, "--print-evidence-template", "--candidate-sha", C], c.io);
    const dir = mkdtempSync(path.join(tmpdir(), "orac-template-"));
    try {
      const file = path.join(dir, "template.json");
      writeFileSync(file, c.lines.join("\n"));
      const run2 = capture();
      const code = await main(["--target", target, "--candidate-sha", C, "--evidence", file, "--now", SYNTHETIC.now], run2.io);
      assert.notEqual(code, 0);
      assert.doesNotMatch(run2.lines.join("\n"), /OVERALL: PASS/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test("print-only helpers", async () => {
  const caps = capture();
  assert.equal(await main(["--target", "production", "--print-capture-commands"], caps.io), 0);
  assert.match(caps.lines.join("\n"), /flyctl status -a orac-operations-api --json/);
  assert.match(caps.lines.join("\n"), /none were run here/);
  const plan = capture();
  assert.equal(await main(["--target", "production", "--rollback-plan"], plan.io), 2); // nothing recorded: cannot run as printed
  assert.match(plan.lines.join("\n"), /No backend rollback image is recorded/);
  const fromEvidence = capture();
  assert.equal(await main(["--target", "production", "--rollback-plan", "--evidence", fixturePath("production.pass.synthetic.json")], fromEvidence.io), 0);
  assert.match(fromEvidence.lines.join("\n"), /--image registry\.fly\.io\/orac-operations-api:deployment-01FICTIONAL000000000074/);
  const runbook = capture();
  assert.equal(await main(["--admin-runbook"], runbook.io), 0);
  assert.match(runbook.lines.join("\n"), /Role to grant: "Admin"/);
  const fp = capture();
  assert.equal(await main(["--fingerprint-env", "FICTIONAL_DB"], { ...fp.io, env: { FICTIONAL_DB: "postgres://u:secretpw@h.example.invalid/db" } }), 0);
  assert.doesNotMatch(fp.lines.join(""), /secretpw|example\.invalid/);
  assert.match(fp.lines.join(""), /sha256:[0-9a-f]{16}/);
});

test("--check-git compares HEAD of the named repository with the candidate", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "orac-git-"));
  try {
    const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
    git("init", "-q");
    git("-c", "user.email=t@example.invalid", "-c", "user.name=fixture", "commit", "-q", "--allow-empty", "-m", "fixture");
    const head = git("rev-parse", "HEAD");
    const evidence = buildReleaseEvidence("staging.pass");
    for (const key of ["candidate", "api", "frontend"]) (evidence[key].sha !== undefined ? (evidence[key].sha = head) : (evidence[key].commit = head));
    evidence.ci.backend.sha = head;
    evidence.ci.frontend.sha = head;
    const file = path.join(dir, "evidence.json");
    writeFileSync(file, JSON.stringify(evidence));
    const c = capture();
    const code = await main(["--target", "staging", "--candidate-sha", head, "--evidence", file, "--check-git", "--repo-root", dir, "--now", SYNTHETIC.now, "--allow-synthetic"], c.io);
    assert.match(c.lines.join("\n"), /\[PASS {3}\] {2}Local checkout HEAD equals the candidate/);
    assert.equal(code, 2); // no matrix supplied: role evidence is BLOCKED, everything else passes
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- probes (loopback stub only)
function stubServer() {
  const seen = [];
  const mode = { redirectHealth: false };
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    if (req.url === "/healthz" && mode.redirectHealth) { res.statusCode = 302; res.setHeader("location", "/elsewhere"); res.end(); }
    else if (req.url === "/healthz") { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ success: true, status: "ok", store_driver: "postgres" })); }
    else if (req.url === "/") { res.end('<html><script src="/assets/app.js"></script><script src="https://third-party.example.invalid/x.js"></script></html>'); }
    else if (req.url === "/assets/app.js") { res.end('const a="https://orac-operations-api-staging.fly.dev/api";'); }
    else { res.statusCode = 404; res.end("no"); }
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, seen, mode, base: `http://127.0.0.1:${server.address().port}` })));
}

test("probes are GET-only, same-origin, loopback-gated and do not follow redirects", async () => {
  const { server, seen, mode, base } = await stubServer();
  try {
    const health = await probeHealth({ apiBaseUrl: base, allowLoopback: true, now: NOW });
    assert.deepEqual({ code: health.status_code, source: health.source, status: health.body.status }, { code: 200, source: "probe", status: "ok" });
    const bundle = await probeFrontendBundle({ frontendUrl: base, allowLoopback: true });
    assert.deepEqual(bundle.api_hosts_in_bundle, ["orac-operations-api-staging.fly.dev"]);
    mode.redirectHealth = true;
    const redirect = await probeHealth({ apiBaseUrl: base, allowLoopback: true });
    assert.equal(redirect.status_code, 302); // reported, not followed
    assert.equal(redirect.body, null);
    assert.ok(!seen.includes("GET /elsewhere"));
    assert.ok(seen.every((line) => line.startsWith("GET ")));
    assert.ok(!seen.some((line) => line.includes("third-party")));
    await assert.rejects(probeHealth({ apiBaseUrl: base }), /loopback/);
    await assert.rejects(probeHealth({ apiBaseUrl: "http://orac-operations-api.fly.dev" }), /https/);
    await assert.rejects(probeHealth({ apiBaseUrl: "https://orac-operations-api-staging.fly.dev", expectedHost: "orac-operations-api.fly.dev" }), /host must be/);
    await assert.rejects(probeHealth({ apiBaseUrl: "https://u:p@orac-operations-api.fly.dev", expectedHost: "orac-operations-api.fly.dev" }), /credentials/);
    await assert.rejects(probeFrontendBundle({ frontendUrl: "https://orac-operations-api.fly.dev" }), /Fly API host/);
  } finally { server.close(); }
});

test("CLI --probe merges observed health and bundle hosts into the evidence", async () => {
  const { server, seen, base } = await stubServer();
  try {
    const c = capture();
    c.io.fetch = globalThis.fetch;
    const args = [...baseArgs("staging", "staging.pass.synthetic.json"), "--probe", "--allow-loopback", "--probe-api-url", base, "--frontend-url", base, "--json"];
    const code = await main(args, c.io);
    const report = JSON.parse(c.lines.join("\n"));
    assert.equal(report.probed, true);
    assert.equal(report.checks.find((x) => x.id === "fly_health").status, "pass");
    assert.match(report.checks.find((x) => x.id === "fly_health").detail, /observed by probe/);
    assert.equal(report.checks.find((x) => x.id === "frontend_api_target").status, "pass");
    assert.equal(code, 0);
    assert.ok(seen.length >= 3 && seen.every((line) => line.startsWith("GET ")));
    // A bundle that contains the production host while staging is the target must fail.
    const prod = capture();
    prod.io.fetch = globalThis.fetch;
    assert.equal(await main([...baseArgs("production", "production.pass.synthetic.json"), "--probe", "--allow-loopback", "--probe-api-url", base, "--frontend-url", base, "--json"], prod.io), 1);
    assert.equal(JSON.parse(prod.lines.join("\n")).checks.find((x) => x.id === "frontend_api_target").status, "fail");
  } finally { server.close(); }
});

test("non-loopback probes need the exact Fly host for the target", async () => {
  const c = capture();
  c.io.fetch = () => { throw new Error("must be refused before any request"); };
  const code = await main([...baseArgs("staging", "staging.pass.synthetic.json"), "--probe", "--probe-api-url", "https://orac-operations-api.fly.dev"], c.io);
  assert.equal(code, 64);
  assert.match(c.errors.join("\n"), /host must be orac-operations-api-staging\.fly\.dev/);
});
