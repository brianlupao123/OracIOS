#!/usr/bin/env node
// Regenerates the checked-in synthetic release fixtures into an explicit directory (never anywhere implicit).
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { stringifyCompact } from "../staging-acceptance/lib/synthetic.mjs";
import { RELEASE_FIXTURES, buildReleaseEvidence } from "./lib/synthetic.mjs";

const outIndex = process.argv.indexOf("--out");
const out = outIndex > 0 ? process.argv[outIndex + 1] : null;
if (!out || out.startsWith("--")) {
  console.error("Pass --out <directory>. Example: --out scripts/release-verification/fixtures");
  process.exit(64);
}
mkdirSync(out, { recursive: true });
for (const [name, variant] of Object.entries(RELEASE_FIXTURES)) {
  writeFileSync(path.join(out, name), `${stringifyCompact(buildReleaseEvidence(variant), 4)}\n`, "utf8");
  console.log(`wrote ${path.join(out, name)}`);
}
