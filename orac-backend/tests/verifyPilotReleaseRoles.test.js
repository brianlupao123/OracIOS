// 12-role evidence matrix, screenshot provenance and supervisor checklist. Synthetic, fictional data only.
// The PNG files are tiny generated images written to a temporary directory.
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runReleaseChecks } from "../../scripts/release-verification/lib/checks.mjs";
import { environmentsFromConfig } from "../../scripts/release-verification/lib/config.mjs";
import { RELEASE_FIXTURES, buildReleaseEvidence } from "../../scripts/release-verification/lib/synthetic.mjs";
import { renderChecklist } from "../../scripts/staging-acceptance/lib/checklist.mjs";
import { emptyMatrixTemplate, validateMatrix } from "../../scripts/staging-acceptance/lib/matrix.mjs";
import { detectImageType, sha256Hex } from "../../scripts/staging-acceptance/lib/provenance.mjs";
import { ROLE_NAMES, WORKFLOW_DEFINITIONS } from "../../scripts/staging-acceptance/lib/roles.mjs";
import { SYNTHETIC, buildHandoffBaselineMatrix, buildSyntheticMatrix, makeSyntheticPng, stringifyCompact, syntheticScreenshotFiles } from "../../scripts/staging-acceptance/lib/synthetic.mjs";
import { MATRIX_FIXTURES } from "../../scripts/staging-acceptance/make-synthetic-fixtures.mjs";
import { run as roleCli } from "../../scripts/staging-acceptance/role-evidence.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const C = SYNTHETIC.candidate;
const NOW = new Date(SYNTHETIC.now);
const validate = (matrix, extra = {}) => validateMatrix(matrix, { candidateSha: C, now: NOW, ...extra });
const withDir = (fn) => {
  const dir = mkdtempSync(path.join(tmpdir(), "orac-shots-"));
  try {
    for (const [name, bytes] of syntheticScreenshotFiles()) writeFileSync(path.join(dir, name), bytes);
    return fn(dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
};

test("the 12 role names match permissions.js when it is present", (t) => {
  const file = path.join(repoRoot, "orac-backend", "src", "permissions.js");
  if (!existsSync(file)) return t.skip("permissions.js is not in this partial checkout");
  const block = /export const roles = \{([\s\S]*?)\};/.exec(readFileSync(file, "utf8"))[1];
  const names = [...block.matchAll(/:\s*"([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(names, [...ROLE_NAMES]);
  assert.equal(names.length, 12);
  assert.ok(!names.some((name) => /^super[\s_-]*admin$/i.test(name.trim())));
});

test("checked-in synthetic fixtures equal what the generators produce", () => {
  for (const [name, variant] of Object.entries(RELEASE_FIXTURES)) {
    const file = readFileSync(path.join(repoRoot, "scripts", "release-verification", "fixtures", name), "utf8");
    assert.equal(file.replace(/\r\n/g, "\n"), `${stringifyCompact(buildReleaseEvidence(variant), 4)}\n`, name);
  }
  for (const [name, build] of Object.entries(MATRIX_FIXTURES)) {
    const file = readFileSync(path.join(repoRoot, "scripts", "staging-acceptance", "fixtures", name), "utf8");
    assert.equal(file.replace(/\r\n/g, "\n"), `${stringifyCompact(build())}\n`, name);
  }
});

test("synthetic screenshots are real, distinct, deterministic PNG files", () => {
  const files = syntheticScreenshotFiles();
  assert.equal(files.size, 12 * 3 + Object.keys(WORKFLOW_DEFINITIONS).length);
  assert.equal(new Set([...files.values()].map(sha256Hex)).size, files.size);
  for (const bytes of files.values()) assert.equal(detectImageType(bytes), "png");
  assert.ok(makeSyntheticPng("a").equals(makeSyntheticPng("a")));
  assert.equal(detectImageType(Buffer.from("not an image")), null);
});

test("sign-in/read/refusal and full workflow are recorded and counted separately", () => {
  const result = validate(buildSyntheticMatrix());
  assert.equal(result.ok, true, result.errors.join("; "));
  assert.equal(result.roles.length, 12);
  assert.deepEqual(result.totals, { roles: 12, read_refusal_passed: 12, workflow_passed: 6, workflow_defined: 6, read_refusal_verified: 0, workflow_verified: 0 });
  // Workflow passing says nothing about read/refusal, and the reverse.
  const noWorkflow = validate(buildSyntheticMatrix({ workflowRoles: [] }));
  assert.equal(noWorkflow.totals.read_refusal_passed, 12);
  assert.equal(noWorkflow.totals.workflow_passed, 0);
  const matrix = buildSyntheticMatrix();
  matrix.roles.Sales.read_refusal.refusal = "failed";
  const failed = validate(matrix);
  assert.equal(failed.roles.find((r) => r.role === "Sales").read_refusal.status, "failed");
  assert.equal(failed.roles.find((r) => r.role === "Sales").workflow.status, "passed");
  const partial = buildSyntheticMatrix();
  partial.roles.Sales.read_refusal.refusal = "not_run";
  assert.equal(validate(partial).roles.find((r) => r.role === "Sales").read_refusal.status, "partial");
});

test("roles without an agreed workflow definition are never counted as defined", () => {
  const result = validate(buildSyntheticMatrix());
  for (const role of ["Admin", "Technician", "Procurement & Stores", "Fleet & Facilities", "HSE & Quality", "Human Resources"]) {
    const row = result.roles.find((r) => r.role === role);
    assert.equal(row.workflow.defined, false);
    assert.equal(row.workflow.status, "not_run");
  }
  const forced = buildSyntheticMatrix();
  forced.roles.Admin.workflow = { status: "passed", scenario: null, evidence: [] };
  const warned = validate(forced);
  assert.match(warned.warnings.join(" "), /Admin: workflow is marked passed but no agreed definition/);
});

test("structure errors: unknown or missing roles, bad status values, secrets", () => {
  const extra = buildSyntheticMatrix();
  extra.roles["Super Admin"] = structuredClone(extra.roles.Admin);
  assert.match(validate(extra).errors.join(" "), /"Super Admin" is not one of the 12 ORAC roles/);
  const missing = buildSyntheticMatrix();
  delete missing.roles.Finance;
  assert.match(validate(missing).errors.join(" "), /Finance: role is missing/);
  const bad = buildSyntheticMatrix();
  bad.roles.Sales.read_refusal.signin = "ok";
  bad.roles.Sales.workflow.status = "done";
  assert.equal(validate(bad).errors.filter((e) => e.startsWith("Sales")).length, 2);
  const leaky = buildSyntheticMatrix();
  leaky.roles.Admin.account_alias = "postgres://u:p@h.example.invalid/db";
  assert.match(validate(leaky).errors.join(" "), /secret-like content/);
  assert.doesNotMatch(validate(leaky).errors.join(" "), /example\.invalid/);
  assert.equal(validate(null).ok, false);
  assert.equal(validate({ schema: "x", roles: {} }).ok, false);
  const wrongEnv = buildSyntheticMatrix();
  wrongEnv.environment = "production";
  assert.match(validate(wrongEnv).errors.join(" "), /environment must be "staging"/);
});

test("screenshot provenance fields are enforced", () => {
  const mutate = (change) => {
    const matrix = buildSyntheticMatrix();
    change(matrix.roles.Technician.read_refusal.evidence[0], matrix);
    return validate(matrix).errors.join(" ");
  };
  assert.match(mutate((s) => { s.sha256 = "0".repeat(64); }), /real 64-character hash/);
  assert.match(mutate((s) => { s.sha256 = "abc"; }), /real 64-character hash/);
  assert.match(mutate((s) => { s.file = "../escape.png"; }), /bare image file name/);
  assert.match(mutate((s) => { s.file = "notes.txt"; }), /bare image file name/);
  assert.match(mutate((s) => { s.captured_at = "2026-12-19T00:00:00Z"; }), /in the future/);
  assert.match(mutate((s) => { s.captured_at = "yesterday"; }), /ISO timestamp/);
  assert.match(mutate((s) => { delete s.captured_by; }), /captured_by is required/);
  assert.match(mutate((s) => { s.role = "Sales"; }), /does not match the Technician record/);
  assert.match(mutate((s) => { s.environment = "production"; }), /environment "production" must be "staging"/);
  assert.match(mutate((s) => { s.candidate_sha = "f".repeat(40); }), /not the candidate/);
  assert.match(mutate((s) => { s.step = "login"; }), /step must be/);
  assert.match(mutate((s) => { s.kind = "photo"; }), /kind must be screenshot or attestation/);
  assert.equal(mutate(() => {}), "");
});

test("hash verification against real files", () => withDir((dir) => {
  const verified = validate(buildSyntheticMatrix(), { evidenceDir: dir });
  assert.equal(verified.ok, true, verified.errors.join("; "));
  assert.equal(verified.totals.read_refusal_verified, 12);
  assert.equal(verified.totals.workflow_verified, 6);
  appendFileSync(path.join(dir, "admin-signin.png"), Buffer.from([0]));
  assert.match(validate(buildSyntheticMatrix(), { evidenceDir: dir }).errors.join(" "), /Admin SHOT-admin-signin: admin-signin\.png does not match its recorded sha256/);
}));

test("hash verification rejects missing files, non-images and symlinks", () => withDir((dir) => {
  rmSync(path.join(dir, "sales-refusal.png"));
  assert.match(validate(buildSyntheticMatrix(), { evidenceDir: dir }).errors.join(" "), /sales-refusal\.png was not found/);
  const matrix = buildSyntheticMatrix();
  const bytes = Buffer.from("this is not an image");
  writeFileSync(path.join(dir, "finance-signin.png"), bytes);
  matrix.roles.Finance.read_refusal.evidence[0].sha256 = sha256Hex(bytes);
  assert.match(validate(matrix, { evidenceDir: dir }).errors.join(" "), /not a PNG, JPEG or WebP image/);
  try {
    rmSync(path.join(dir, "hr-signin.png"));
    symlinkSync(path.join(dir, "admin-refusal.png"), path.join(dir, "human-resources-signin.png"));
  } catch { return; } // symlinks unavailable (for example Windows without privileges)
  rmSync(path.join(dir, "human-resources-signin.png"), { force: true });
  symlinkSync(path.join(dir, "admin-refusal.png"), path.join(dir, "human-resources-signin.png"));
  assert.match(validate(buildSyntheticMatrix(), { evidenceDir: dir }).errors.join(" "), /human-resources-signin\.png is not a regular file/);
}));

test("evidence recorded at another SHA is stale, not passed", () => {
  const matrix = buildSyntheticMatrix();
  const result = validateMatrix(matrix, { candidateSha: "9".repeat(40), now: NOW });
  assert.equal(result.stale, true);
  assert.ok(result.roles.every((r) => r.read_refusal.effective === "stale" && r.workflow.effective === "stale"));
  assert.equal(result.totals.read_refusal_passed, 0);
  assert.match(result.warnings[0], /stale until re-run/);
});

test("release gate: matrix absent or stale blocks; failure fails; attested evidence warns", () => {
  const config = environmentsFromConfig({
    productionToml: 'app = "orac-operations-api"\n[env]\n STORE_DRIVER = "postgres"\n', stagingToml: 'app = "orac-operations-api-staging"\n[env]\n STORE_DRIVER = "postgres"\n', renderYaml: null
  });
  const gate = (matrixValidation, options = {}) => runReleaseChecks({ evidence: buildReleaseEvidence("staging.pass"), config, target: "staging", candidateSha: C, now: NOW, options: { allowSynthetic: true, ...options }, matrixValidation });
  const id = (outcome, key) => outcome.checks.find((c) => c.id === key).status;
  assert.equal(id(gate(null), "role_read_refusal"), "blocked");
  assert.equal(gate(null).overall, "BLOCKED");
  assert.equal(id(gate(validateMatrix(buildSyntheticMatrix(), { candidateSha: "9".repeat(40), now: NOW })), "role_read_refusal"), "blocked");
  const failing = buildSyntheticMatrix();
  failing.roles.Finance.read_refusal.refusal = "failed";
  assert.equal(gate(validate(failing)).overall, "FAIL");
  const good = gate(validate(buildSyntheticMatrix()));
  assert.equal(good.overall, "PASS");
  assert.equal(id(good, "role_provenance"), "warn");
  assert.equal(id(good, "role_workflow"), "warn");
  assert.equal(gate(validate(buildSyntheticMatrix()), { requireProvenance: true }).overall, "BLOCKED");
  assert.equal(gate(validate(buildSyntheticMatrix()), { requireFullWorkflows: true }).overall, "BLOCKED");
  withDir((dir) => {
    const verified = gate(validate(buildSyntheticMatrix(), { evidenceDir: dir }), { requireProvenance: true });
    assert.equal(verified.overall, "PASS");
    assert.equal(id(verified, "role_provenance"), "pass");
  });
});

test("HANDOFF baseline is well formed but only attested: 12/12 scoped checks, 6/12 workflows, no artefacts", () => {
  const baseline = buildHandoffBaselineMatrix();
  const result = validateMatrix(baseline, { candidateSha: baseline.candidate_sha, now: NOW });
  assert.equal(result.ok, true, result.errors.join("; "));
  assert.equal(result.totals.read_refusal_passed, 12);
  assert.equal(result.totals.workflow_passed, 6);
  assert.ok(result.roles.every((r) => r.read_refusal.provenance === "attested"));
  const text = renderChecklist({ validation: result, matrix: baseline, candidateSha: baseline.candidate_sha, now: NOW });
  assert.match(text, /attested, no artefact/);
  assert.doesNotMatch(text, /hash-verified/);
  assert.match(text, /NONE AGREED/);
});

test("supervisor checklist lists all 12 roles, leaves every box unticked and states what is not covered", () => withDir((dir) => {
  const matrix = buildSyntheticMatrix();
  const validation = validate(matrix, { evidenceDir: dir });
  const text = renderChecklist({ validation, matrix, candidateSha: C, matrixSha256: "a".repeat(64), evidenceDirGiven: true, now: NOW });
  for (const role of ROLE_NAMES) assert.match(text, new RegExp(`### \\d+\\. ${role.replace(/[&]/g, "\\&")}`));
  assert.doesNotMatch(text, /\[x\]/i);
  assert.ok((text.match(/- \[ \]/g) ?? []).length >= 12 * 5);
  assert.match(text, /SYNTHETIC FIXTURE: fictional data/);
  assert.match(text, /Candidate SHA under review: `0123456789abcdef/);
  assert.match(text, /checked against an evidence directory/);
  assert.match(text, new RegExp(sha256Hex(syntheticScreenshotFiles().get("admin-signin.png")).slice(0, 12)));
  assert.match(text, /hash-verified/);
  assert.match(text, /Sign-in\/read\/refusal passed: 12 of 12\. Full workflow passed: 6 of 12/);
  assert.match(text, /No production backup or restore is claimed here/);
  assert.match(text, /No real account invitation is claimed here/);
  assert.match(text, /Management escalation still needs a hosted fictional office/);
  assert.match(text, /Full workflow has no agreed definition for: Admin, Technician, Procurement & Stores, Fleet & Facilities, HSE & Quality, Human Resources/);
  const unchecked = renderChecklist({ validation: validate(matrix), matrix, candidateSha: C, now: NOW });
  assert.match(unchecked, /NOT checked; hashes are declared only/);
  assert.match(unchecked, /declared, file not checked/);
  assert.doesNotMatch(unchecked, /\| hash-verified \|/);
  const stale = renderChecklist({ validation: validateMatrix(matrix, { candidateSha: "9".repeat(40), now: NOW }), matrix, candidateSha: "9".repeat(40), now: NOW });
  assert.match(stale, /STALE/);
}));

test("checklist flags invalid screenshots instead of presenting them as evidence", () => withDir((dir) => {
  const matrix = buildSyntheticMatrix();
  matrix.roles.Sales.read_refusal.evidence[0].sha256 = "1".repeat(64);
  const validation = validate(matrix, { evidenceDir: dir });
  const text = renderChecklist({ validation, matrix, candidateSha: C, evidenceDirGiven: true, now: NOW });
  assert.match(text, /INVALID, see errors/);
  assert.match(text, /Errors to fix before this checklist is relied on/);
}));

test("template starts with every role not_run", () => {
  const template = emptyMatrixTemplate();
  assert.deepEqual(Object.keys(template.roles), [...ROLE_NAMES]);
  for (const record of Object.values(template.roles)) {
    assert.deepEqual([record.read_refusal.signin, record.read_refusal.permitted_read, record.read_refusal.refusal, record.workflow.status], ["not_run", "not_run", "not_run", "not_run"]);
  }
  assert.equal(validateMatrix(template, { candidateSha: C, now: NOW }).ok, false); // placeholder SHA
});

// ---------------------------------------------------------------- role CLI
const cli = (args, options = {}) => {
  const out = [];
  const err = [];
  const code = roleCli(args, { stdout: (l) => out.push(l), stderr: (l) => err.push(l), now: NOW, ...options });
  return { code, out: out.join("\n"), err: err.join("\n") };
};
const fixture = (name) => path.join(repoRoot, "scripts", "staging-acceptance", "fixtures", name);

test("role CLI: validate, fail fixture, template, checklist to screen", () => {
  assert.equal(cli(["validate", "--matrix", fixture("role-matrix.pass.synthetic.json"), "--candidate-sha", C]).code, 0);
  const failed = cli(["validate", "--matrix", fixture("role-matrix.fail.synthetic.json"), "--candidate-sha", C]);
  assert.equal(failed.code, 1);
  assert.match(failed.out, /"Super Admin" is not one of the 12 ORAC roles/);
  assert.match(failed.out, /Technician SHOT-technician-signin: sha256 must be a real 64-character hash/);
  assert.match(failed.out, /Sales .*not the candidate/);
  const json = cli(["validate", "--json", "--matrix", fixture("role-matrix.pass.synthetic.json"), "--candidate-sha", C]);
  assert.equal(JSON.parse(json.out).totals.read_refusal_passed, 12);
  assert.equal(cli(["template"]).code, 0);
  assert.equal(JSON.parse(cli(["template", "--candidate-sha", C]).out).candidate_sha, C);
  const screen = cli(["checklist", "--matrix", fixture("role-matrix.pass.synthetic.json"), "--candidate-sha", C]);
  assert.equal(screen.code, 0);
  assert.match(screen.out, /# ORAC staging role evidence checklist/);
  assert.match(screen.out, /Matrix file sha256: `[0-9a-f]{64}`/);
  assert.equal(cli([]).code, 0);
  assert.equal(cli(["bogus"]).code, 64);
  assert.equal(cli(["validate", "--matrix", fixture("role-matrix.pass.synthetic.json")]).code, 64);
  assert.equal(cli(["validate", "--candidate-sha", C]).code, 64);
  assert.equal(cli(["validate", "--matrix", "/nonexistent.json", "--candidate-sha", C]).code, 64);
  assert.equal(cli(["validate", "--matrix", fixture("role-matrix.pass.synthetic.json"), "--candidate-sha", C, "--token", "x"]).code, 64);
});

test("role CLI: verifies a real screenshot directory", () => withDir((dir) => {
  const ok = cli(["validate", "--matrix", fixture("role-matrix.pass.synthetic.json"), "--candidate-sha", C, "--evidence-dir", dir]);
  assert.equal(ok.code, 0);
  assert.match(ok.out, /hash-verified 12\/12/);
  appendFileSync(path.join(dir, "operations-refusal.png"), Buffer.from([1]));
  assert.equal(cli(["validate", "--matrix", fixture("role-matrix.pass.synthetic.json"), "--candidate-sha", C, "--evidence-dir", dir]).code, 1);
}));

test("role CLI: --write creates one new .md file in the working directory and never overwrites", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "orac-checklist-"));
  const original = process.cwd();
  try {
    process.chdir(dir);
    const base = ["checklist", "--matrix", fixture("role-matrix.pass.synthetic.json"), "--candidate-sha", C];
    const first = cli([...base, "--write", "checklist.md"]);
    assert.equal(first.code, 0);
    assert.match(readFileSync(path.join(dir, "checklist.md"), "utf8"), /ORAC staging role evidence checklist/);
    assert.equal(cli([...base, "--write", "checklist.md"]).code, 64);
    assert.equal(cli([...base, "--write", "checklist.md", "--force"]).code, 0);
    assert.equal(cli([...base, "--write", "../outside.md"]).code, 64);
    assert.equal(cli([...base, "--write", "notes.txt"]).code, 64);
    assert.equal(existsSync(path.join(dir, "..", "outside.md")), false);
  } finally { process.chdir(original); rmSync(dir, { recursive: true, force: true }); }
});
