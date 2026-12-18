import { redactText } from "./redact.mjs";

const TAG = { pass: "PASS   ", fail: "FAIL   ", blocked: "BLOCKED", warn: "WARN   ", "n/a": "N/A    " };
export const EXIT = { PASS: 0, FAIL: 1, BLOCKED: 2, USAGE: 64 };

export function renderReport({ target, candidateSha, overall, checks, now, probed, synthetic, matrixTotals }) {
  const lines = [];
  if (synthetic) lines.push("*** SYNTHETIC FIXTURE RUN: fictional evidence, not a release result ***", "");
  lines.push(`ORAC pilot release check (${target}) candidate ${candidateSha}`);
  lines.push(`Mode: ${probed ? "read-only GET probes were made (--probe)" : "preview: supplied evidence only, no network, nothing written"}; checked ${now.toISOString()}`);
  lines.push("");
  for (const check of checks) lines.push(`[${TAG[check.status]}]${check.gate ? " " : "*"} ${check.title}`, `          ${check.detail}`);
  lines.push("", "* = advisory, does not change the overall result");
  if (matrixTotals) lines.push(`Roles: sign-in/read/refusal ${matrixTotals.read_refusal_passed}/12 passed; full workflow ${matrixTotals.workflow_passed}/12 passed (separate results).`);
  lines.push("", `OVERALL: ${overall}`);
  lines.push("", "Not claimed by this tool: a production backup or restore, a real account invitation, or any deploy, flag change, data write or password change.");
  return redactText(lines.join("\n"));
}
