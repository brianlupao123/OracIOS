// Guards on the scripts themselves: preview by default, no live side effects, no secret handling.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const roots = [path.join(repoRoot, "scripts", "release-verification"), path.join(repoRoot, "scripts", "staging-acceptance"), path.join(repoRoot, "orac-backend", "scripts", "verify-pilot-release.mjs")];

function sources(target) {
  const info = statSync(target);
  if (info.isFile()) return /\.mjs$/.test(target) ? [target] : [];
  return readdirSync(target).flatMap((name) => sources(path.join(target, name)));
}
const files = roots.flatMap(sources);
const code = (file) => readFileSync(file, "utf8").split(/\r?\n/).filter((line) => !/^\s*(\/\/|\*)/.test(line)).join("\n");
const rel = (file) => path.relative(repoRoot, file).replace(/\\/g, "/");

test("the scripts found are the ones this lane owns", () => {
  assert.ok(files.length >= 15);
  for (const file of files) assert.match(rel(file), /^(scripts\/(release-verification|staging-acceptance)\/|orac-backend\/scripts\/verify-pilot-release)/);
});

test("scripts never execute deploys, database clients or shell commands", () => {
  for (const file of files) {
    const text = code(file);
    assert.doesNotMatch(text, /(?<![.\w])(exec|execSync|spawn|spawnSync|fork)\s*\(/, rel(file));
    const childProcess = [...text.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']node:child_process["']/g)].map((m) => m[1].trim());
    assert.doesNotMatch(text, /child_process["']\)|import\s+\*|import\s+\w+\s+from\s*["']node:child_process/, rel(file));
    if (childProcess.length) assert.deepEqual([rel(file), childProcess], ["scripts/release-verification/lib/cli.mjs", ["execFileSync"]]);
    assert.doesNotMatch(text, /from ["'](?:pg|node:http2?|node:net|node:tls)["']|require\(["']pg["']\)/, rel(file));
    // flyctl/psql only ever appear inside printed text, never as an executed program.
    const execFileCalls = [...text.matchAll(/execFileSync\(\s*([^,)]+)/g)].map((m) => m[1].trim());
    for (const program of execFileCalls) assert.equal(program, '"git"', `${rel(file)} runs ${program}`);
  }
});

test("only the git HEAD read and the explicit checklist/fixture writers touch the filesystem for writing", () => {
  const writers = files.filter((file) => /writeFileSync|mkdirSync|appendFileSync|rmSync|unlinkSync|rename/.test(code(file))).map(rel).sort();
  assert.deepEqual(writers, [
    "scripts/release-verification/make-synthetic-fixtures.mjs",
    "scripts/staging-acceptance/make-synthetic-fixtures.mjs",
    "scripts/staging-acceptance/role-evidence.mjs"
  ]);
});

test("network access exists only in the opt-in probe module, with GET requests", () => {
  const users = files.filter((file) => /\bfetch\b/.test(code(file))).map(rel).sort();
  assert.deepEqual(users, ["scripts/release-verification/lib/cli.mjs", "scripts/release-verification/lib/probe.mjs"]);
  const probe = code(path.join(repoRoot, "scripts", "release-verification", "lib", "probe.mjs"));
  assert.doesNotMatch(probe, /method:\s*["'](?!GET)/);
  assert.match(probe, /redirect: "manual"/);
});

test("scripts do not read named credentials from the environment", () => {
  for (const file of files) {
    const text = code(file);
    assert.doesNotMatch(text, /process\.env\.[A-Za-z_]+|process\.env\[/, rel(file));
    // The whole environment object is only ever handed to the fingerprint helper, which reads one caller-named variable.
    if (/process\.env\b/.test(text)) assert.ok(["scripts/release-verification/lib/cli.mjs", "scripts/release-verification/lib/fingerprint.mjs"].includes(rel(file)), rel(file));
  }
  const cliText = code(path.join(repoRoot, "scripts", "release-verification", "lib", "cli.mjs"));
  assert.doesNotMatch(cliText, /\benv\.[A-Za-z_]|\benv\[/);
});

test("no script prints, stores or sets a password or flag, and none names a Super Admin role to grant", () => {
  for (const file of files) {
    const text = code(file);
    assert.doesNotMatch(text, /feature_?flag|setFlag|ORAC_[A-Z_]+_ENABLED\s*=/, rel(file));
    assert.doesNotMatch(text, /bcrypt|argon2|hashPassword|setPassword|resetPassword/i, rel(file));
  }
  const granted = files.filter((file) => /roles\.SUPER|"Super Admin"/.test(code(file)) && !/admin-onboarding|synthetic|matrix\.mjs/.test(file));
  assert.deepEqual(granted.map(rel), []);
});
