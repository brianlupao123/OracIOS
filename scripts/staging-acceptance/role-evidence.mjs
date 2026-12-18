#!/usr/bin/env node
// 12-role evidence matrix: template, validate, supervisor checklist. Print-only unless --write is given.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { UsageError, parseArgs } from "../release-verification/lib/args.mjs";
import { redactText } from "../release-verification/lib/redact.mjs";
import { renderChecklist } from "./lib/checklist.mjs";
import { emptyMatrixTemplate, validateMatrix } from "./lib/matrix.mjs";

const USAGE = `Usage:
  node scripts/staging-acceptance/role-evidence.mjs template [--candidate-sha <sha>]
  node scripts/staging-acceptance/role-evidence.mjs validate  --matrix <file> --candidate-sha <sha> [--evidence-dir <dir>] [--json]
  node scripts/staging-acceptance/role-evidence.mjs checklist --matrix <file> --candidate-sha <sha> [--evidence-dir <dir>] [--write <new-file.md> [--force]]
Prints to the screen by default. --write creates one new file inside the current directory; it never overwrites without --force.`;

export function run(argv, io = {}) {
  const out = io.stdout ?? ((line) => process.stdout.write(`${line}\n`));
  const err = io.stderr ?? ((line) => process.stderr.write(`${line}\n`));
  try {
    const [command, ...rest] = argv;
    if (!command || command === "--help") {
      out(USAGE);
      return 0;
    }
    const args = parseArgs(rest, { flags: ["json", "force"], options: ["matrix", "candidate-sha", "evidence-dir", "now", "write"] });
    const value = (name) => args.values[name];
    const now = value("now") ? new Date(value("now")) : (io.now ?? new Date());
    if (Number.isNaN(now.getTime())) throw new UsageError("--now must be an ISO timestamp.");
    if (command === "template") {
      out(JSON.stringify(emptyMatrixTemplate(value("candidate-sha")), null, 2));
      return 0;
    }
    if (!["validate", "checklist"].includes(command)) throw new UsageError(`Unknown command "${command}".`);
    const candidateSha = value("candidate-sha");
    if (!/^[0-9a-f]{40}$/.test(candidateSha || "")) throw new UsageError("--candidate-sha must be an explicit 40-character lowercase SHA.");
    if (!value("matrix")) throw new UsageError("--matrix <file> is required.");
    const bytes = readFileSync(value("matrix"));
    let matrix;
    try {
      matrix = JSON.parse(bytes.toString("utf8"));
    } catch {
      throw new UsageError("--matrix is not valid JSON.");
    }
    const validation = validateMatrix(matrix, { candidateSha, environment: "staging", now, evidenceDir: value("evidence-dir") ?? null });
    if (command === "validate") {
      if (args.flags.has("json")) out(redactText(JSON.stringify({ ok: validation.ok, errors: validation.errors, warnings: validation.warnings, stale: validation.stale, totals: validation.totals }, null, 2)));
      else {
        out(`Role matrix at ${matrix.candidate_sha} vs candidate ${candidateSha}: ${validation.ok ? "well formed" : `${validation.errors.length} error(s)`}${validation.stale ? ", STALE" : ""}`);
        if (validation.totals) out(`Sign-in/read/refusal passed ${validation.totals.read_refusal_passed}/12 (hash-verified ${validation.totals.read_refusal_verified}/12); full workflow passed ${validation.totals.workflow_passed}/12 (hash-verified ${validation.totals.workflow_verified}/12); workflow defined for ${validation.totals.workflow_defined} roles.`);
        for (const message of validation.errors) out(`  error: ${redactText(message)}`);
        for (const message of validation.warnings) out(`  warning: ${redactText(message)}`);
      }
      return validation.ok ? 0 : 1;
    }
    const markdown = redactText(renderChecklist({
      validation, matrix, candidateSha, now,
      matrixSha256: createHash("sha256").update(bytes).digest("hex"),
      evidenceDirGiven: Boolean(value("evidence-dir"))
    }));
    if (value("write")) {
      const target = path.resolve(process.cwd(), value("write"));
      if (path.relative(process.cwd(), target).startsWith("..") || path.isAbsolute(path.relative(process.cwd(), target))) throw new UsageError("--write must name a file inside the current directory.");
      if (!/\.md$/i.test(target)) throw new UsageError("--write must end in .md.");
      if (existsSync(target) && !args.flags.has("force")) throw new UsageError("That file exists. Use a new name or --force.");
      writeFileSync(target, `${markdown}\n`, "utf8");
      out(`Wrote ${path.relative(process.cwd(), target)} (${validation.errors.length} validation error(s)).`);
    } else out(markdown);
    return validation.ok ? 0 : 1;
  } catch (error) {
    err(`Stopped: ${redactText(error.message)}`);
    return 64;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = run(process.argv.slice(2));
}
