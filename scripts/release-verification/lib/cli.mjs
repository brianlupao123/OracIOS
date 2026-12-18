// Release checker CLI. Default = preview over supplied evidence. Probes and git reads are explicit flags.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { UsageError, parseArgs } from "./args.mjs";
import { renderAdminRunbook } from "./admin-onboarding.mjs";
import { runReleaseChecks } from "./checks.mjs";
import { loadRepoConfig } from "./config.mjs";
import { fingerprintFromEnv } from "./fingerprint.mjs";
import { probeFrontendBundle, probeHealth } from "./probe.mjs";
import { EXIT, renderReport } from "./report.mjs";
import { redactText } from "./redact.mjs";
import { buildRollbackPlan, renderRollbackPlan } from "./rollback.mjs";
import { validateMatrix } from "../../staging-acceptance/lib/matrix.mjs";

const SPEC = {
  flags: ["probe", "check-git", "json", "rollback-plan", "admin-runbook", "print-capture-commands", "print-evidence-template", "allow-synthetic", "require-provenance", "require-full-workflows", "allow-loopback", "help"],
  options: ["target", "candidate-sha", "evidence", "matrix", "evidence-dir", "frontend-url", "probe-api-url", "expect-api-base", "now", "repo-root", "fingerprint-env", "max-snapshot-age-hours", "max-evidence-age-hours"]
};

export const USAGE = `Usage (run from orac-backend/):
  node scripts/verify-pilot-release.mjs --target staging|production --candidate-sha <40-hex> --evidence <file.json>
      [--matrix <role-matrix.json> [--evidence-dir <dir>]] [--check-git] [--json]
      [--probe [--frontend-url <https://portal>]] [--require-provenance] [--require-full-workflows]
  Print-only helpers (no checks run):
      --rollback-plan --target <env> [--evidence <file.json>]     rollback commands for review
      --admin-runbook                                             production Admin onboarding steps
      --print-capture-commands --target <env>                     read-only commands that gather evidence
      --print-evidence-template --target <env>                    blank evidence skeleton
      --fingerprint-env NAME                                      hash of the database URL held in $NAME (value never shown)
Exit codes: 0 PASS, 1 FAIL, 2 BLOCKED (missing evidence), 64 usage error.
Nothing is deployed, written, posted or changed. --probe makes GET requests only.`;

const readJson = (file, label) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new UsageError(`${label} could not be read as JSON (${error.code ?? "parse error"}).`);
  }
};

function captureCommands(target, config) {
  const deploy = config[target];
  if (!deploy) throw new UsageError(`No deploy file names an app for ${target}.`);
  return [
    `READ-ONLY EVIDENCE COMMANDS for ${target} (print only). Confirm flag spelling with --help first; none were run here.`,
    "",
    `flyctl status -a ${deploy.app} --json            # image, release version, machines and checks -> api.*`,
    `flyctl releases -a ${deploy.app}                 # record the PREVIOUS image before any deploy -> rollback.backend_image`,
    `flyctl image show -a ${deploy.app}`,
    `curl -fsS https://${deploy.host}${deploy.health_path ?? "/healthz"}   # -> api.health (wakes an auto-stopped machine)`,
    "gh run list --commit <candidate-sha>           # backend / frontend CI -> ci.*",
    "node scripts/verify-pilot-release.mjs --fingerprint-env STAGING_DATABASE_URL     # -> databases.staging",
    "node scripts/verify-pilot-release.mjs --fingerprint-env PRODUCTION_DATABASE_URL  # -> databases.production",
    "   (set those variables from your secret store in a private shell; only hashes are printed)",
    "node scripts/verify-pilot-release.mjs --probe --frontend-url <portal-url> ...      # -> frontend.api_hosts_in_bundle",
    "",
    "Provider snapshot and restore evidence comes from the provider's console or CLI and the named approver; this tool cannot create it."
  ].join("\n");
}

function evidenceTemplate(target, candidate) {
  const template = {
    schema: "orac-release-evidence/1", target, captured_at: "<ISO time>",
    candidate: { sha: candidate, branch: "<review branch>" },
    ci: { backend: { sha: candidate, conclusion: "<success>", run_ref: "<run id>" }, frontend: { sha: candidate, conclusion: "<success>", run_ref: "<run id>" } },
    api: { app: "<fly app>", version: "<release number>", commit: "<commit the API reports>", image: "<running image>", expected_image: "<image printed by deploy>", health: { status_code: "<200>", observed_at: "<ISO>", body: { success: "<true>", status: "<ok>", store_driver: "<postgres>" } }, machines: { total: "<n>", started: "<n>", checks_passing: "<n>", checks_total: "<n>" } },
    frontend: { release_id: "<portal deploy id>", commit: "<commit the bundle reports>", api_base_url: "<API base baked into the bundle>", api_hosts_in_bundle: ["<hosts from --probe>"] },
    databases: { staging: { host_fingerprint: "<sha256:...>", database_fingerprint: "<sha256:...>" }, production: { host_fingerprint: "<sha256:...>", database_fingerprint: "<sha256:...>" } }
  };
  if (target === "production") {
    template.backup = { provider: "<provider>", snapshot_ref: "<snapshot id>", environment: "production", database_fingerprint: "<production fingerprint>", tables_covered: ["store", "stored_files"], taken_at: "<ISO>", approval: { approved_by: "<name>", approved_at: "<ISO>", ref: "<approval reference>" }, restore_test: { performed: false, restored_at: "<ISO>", target_fingerprint: "<separate database fingerprint>", verified_by: "<name>", evidence_ref: "<ref>", row_counts: { store: { source: 0, restored: 0 }, stored_files: { source: 0, restored: 0 } } } };
    template.rollback = { backend_image: { ref: "registry.fly.io/<prod app>:<tag>", recorded_at: "<ISO>", source: "flyctl releases" }, frontend: { kind: "commit", ref: "<40-hex previous portal commit or deploy id>", recorded_at: "<ISO>" } };
    template.admin_onboarding = { requested_role: "Admin", preflight: { inspect_ref: "<saved output ref>", active_admin_count_before: "<n>" }, setup_flow: { status: "not_started" } };
  }
  return JSON.stringify(template, null, 2);
}

export async function main(argv, io = {}) {
  const out = io.stdout ?? ((line) => process.stdout.write(`${line}\n`));
  const err = io.stderr ?? ((line) => process.stderr.write(`${line}\n`));
  const env = io.env ?? process.env;
  try {
    const args = parseArgs(argv, SPEC);
    const has = (flag) => args.flags.has(flag);
    const value = (name) => args.values[name];
    if (has("help") || argv.length === 0) {
      out(USAGE);
      return EXIT.PASS;
    }
    const now = value("now") ? new Date(value("now")) : (io.now ?? new Date());
    if (Number.isNaN(now.getTime())) throw new UsageError("--now must be an ISO timestamp.");
    if (value("fingerprint-env")) {
      const fp = fingerprintFromEnv(value("fingerprint-env"), env);
      out(JSON.stringify(fp, null, 2));
      return EXIT.PASS;
    }
    if (has("admin-runbook")) {
      out(renderAdminRunbook());
      return EXIT.PASS;
    }
    const here = path.dirname(fileURLToPath(import.meta.url));
    const repoRoot = value("repo-root") ?? path.resolve(here, "..", "..", "..");
    const config = io.config ?? loadRepoConfig(repoRoot);
    const target = value("target");
    if (!["staging", "production"].includes(target)) throw new UsageError("--target must be staging or production.");
    if (has("print-capture-commands")) {
      out(captureCommands(target, config));
      return EXIT.PASS;
    }
    if (has("print-evidence-template")) {
      out(evidenceTemplate(target, value("candidate-sha") ?? "<40-hex candidate SHA>"));
      return EXIT.PASS;
    }
    if (has("rollback-plan")) {
      const evidence = value("evidence") ? readJson(value("evidence"), "--evidence") : null;
      const plan = buildRollbackPlan({
        target, config,
        backendImage: evidence?.rollback?.backend_image?.ref,
        frontendRef: evidence?.rollback?.frontend?.ref,
        frontendKind: evidence?.rollback?.frontend?.kind
      });
      out(renderRollbackPlan(plan));
      return plan.problems.length ? EXIT.BLOCKED : EXIT.PASS;
    }

    const candidateSha = value("candidate-sha");
    if (!/^[0-9a-f]{40}$/.test(candidateSha || "")) throw new UsageError("--candidate-sha must be an explicit 40-character lowercase SHA.");
    if (!value("evidence")) throw new UsageError("--evidence <file.json> is required.");
    let evidence = readJson(value("evidence"), "--evidence");

    let probed = false;
    if (has("probe")) {
      const envConfig = config[target];
      if (!envConfig) throw new UsageError(`No deploy file names an app for ${target}.`);
      const fetchImpl = io.fetch ?? globalThis.fetch;
      const allowLoopback = has("allow-loopback");
      const apiUrl = value("probe-api-url") ?? `https://${envConfig.host}`;
      const health = await probeHealth({ apiBaseUrl: apiUrl, expectedHost: envConfig.host, allowLoopback, fetchImpl, now });
      evidence = { ...evidence, api: { ...(evidence.api ?? {}), health } };
      probed = true;
      if (value("frontend-url")) {
        const bundle = await probeFrontendBundle({ frontendUrl: value("frontend-url"), allowLoopback, fetchImpl });
        evidence = { ...evidence, frontend: { ...(evidence.frontend ?? {}), api_hosts_in_bundle: bundle.api_hosts_in_bundle } };
      }
    }

    let matrixValidation = null;
    if (value("matrix")) {
      const matrix = readJson(value("matrix"), "--matrix");
      matrixValidation = validateMatrix(matrix, { candidateSha, environment: "staging", now, evidenceDir: value("evidence-dir") ?? null });
    }

    let gitHead = null;
    if (has("check-git")) {
      try {
        gitHead = execFileSync("git", ["-C", repoRoot, "rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      } catch {
        throw new UsageError("--check-git could not read git HEAD from the repository root.");
      }
    }

    const { checks, overall } = runReleaseChecks({
      evidence, config, target, candidateSha, now, gitHead, matrixValidation,
      options: {
        allowSynthetic: has("allow-synthetic"),
        requireProvenance: has("require-provenance"),
        requireFullWorkflows: has("require-full-workflows"),
        expectApiBase: value("expect-api-base"),
        maxSnapshotAgeHours: value("max-snapshot-age-hours") ? Number(value("max-snapshot-age-hours")) : undefined,
        maxEvidenceAgeHours: value("max-evidence-age-hours") ? Number(value("max-evidence-age-hours")) : undefined
      }
    });
    if (has("json")) out(redactText(JSON.stringify({ target, candidate_sha: candidateSha, overall, probed, synthetic: evidence.synthetic === true, checks }, null, 2)));
    else out(renderReport({ target, candidateSha, overall, checks, now, probed, synthetic: evidence.synthetic === true, matrixTotals: matrixValidation?.totals }));
    return EXIT[overall];
  } catch (error) {
    err(`Stopped: ${redactText(error?.message ?? "unexpected error")}`);
    return EXIT.USAGE;
  }
}
