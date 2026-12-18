#!/usr/bin/env node
// Writes the synthetic role matrices (JSON) and, with --screenshots, the tiny generated PNG files they reference.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildHandoffBaselineMatrix, buildSyntheticMatrix, stringifyCompact, syntheticScreenshotFiles } from "./lib/synthetic.mjs";
import { WORKFLOW_DEFINITIONS } from "./lib/roles.mjs";

export const MATRIX_FIXTURES = Object.freeze({
  "role-matrix.pass.synthetic.json": () => buildSyntheticMatrix({ workflowRoles: Object.keys(WORKFLOW_DEFINITIONS) }),
  "role-matrix.handoff-baseline.json": () => buildHandoffBaselineMatrix(),
  "role-matrix.fail.synthetic.json": () => {
    const matrix = buildSyntheticMatrix({ workflowRoles: ["Sales"] });
    matrix.roles.Finance.read_refusal.refusal = "failed";
    matrix.roles.Technician.read_refusal.evidence[0].sha256 = "0".repeat(64);
    matrix.roles.Sales.read_refusal.evidence[1].candidate_sha = "f".repeat(40);
    matrix.roles["Super Admin"] = structuredClone(matrix.roles.Admin);
    return matrix;
  }
});

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"))) {
  const get = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
  const out = get("--out");
  const shots = get("--screenshots");
  if (!out && !shots) {
    console.error("Pass --out <dir> for the matrix JSON and/or --screenshots <dir> for the generated PNG files.");
    process.exit(64);
  }
  if (out) {
    mkdirSync(out, { recursive: true });
    for (const [name, build] of Object.entries(MATRIX_FIXTURES)) {
      writeFileSync(path.join(out, name), `${stringifyCompact(build())}\n`, "utf8");
      console.log(`wrote ${path.join(out, name)}`);
    }
  }
  if (shots) {
    mkdirSync(shots, { recursive: true });
    for (const [name, bytes] of syntheticScreenshotFiles()) writeFileSync(path.join(shots, name), bytes);
    console.log(`wrote ${syntheticScreenshotFiles().size} synthetic PNG files to ${shots}`);
  }
}
