// Read-only Sage practice rehearsal for one worker-month. Reads a chain (from payChain.js) and an
// optional fictional Sage practice export, and reports differences. It posts nothing, sends nothing
// and opens no network connection. Preview by default; a file is written only with --write.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const key = (r) => [r.employee_code, r.date, r.type, r.project || ""].join("|");
const cents = (v) => Math.round(Number(v) * 100);

export function rehearsalWorksheet(chain) {
  const header = "employee_code,date,type,project,orac_hours,sage_practice_hours,difference";
  const rows = chain.worksheet.lines.map((l) => [l.employee_code, l.date, l.type, l.project, l.hours.toFixed(2), "", ""].join(","));
  return [header, ...rows, ["TOTAL", "", "", "", chain.hours.total.toFixed(2), "", ""].join(",")].join("\r\n") + "\r\n";
}

// sageRows: [{employee_code, date, type, project?, hours}] from a PRACTICE company export.
// imported: {gross_minor?, sage_gross_minor?} optional, compared for equality only. No rate or tax maths.
export function compareSageRehearsal(chain, sageRows, { oracGrossMinor, sageGrossMinor } = {}) {
  const diffs = [];
  const sage = new Map();
  for (const r of sageRows) sage.set(key(r), (sage.get(key(r)) || 0) + cents(r.hours));
  const orac = new Map();
  for (const l of chain.worksheet.lines) orac.set(key(l), (orac.get(key(l)) || 0) + cents(l.hours));
  for (const k of new Set([...orac.keys(), ...sage.keys()])) {
    if ((orac.get(k) || 0) !== (sage.get(k) || 0)) diffs.push({ line: k, orac_hours: (orac.get(k) || 0) / 100, sage_hours: (sage.get(k) || 0) / 100 });
  }
  if (oracGrossMinor !== undefined && sageGrossMinor !== undefined && oracGrossMinor !== sageGrossMinor) {
    diffs.push({ line: "gross_minor", orac_hours: null, sage_hours: null, orac_minor: oracGrossMinor, sage_minor: sageGrossMinor });
  }
  return { ok: diffs.length === 0, differences: diffs, posting: false, mode: "read_only_rehearsal" };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
  if (!arg("--chain")) { console.error("usage: node sageRehearsal.js --chain chain.json [--sage sage.json] [--write out.csv]"); process.exit(2); }
  const chain = JSON.parse(readFileSync(arg("--chain"), "utf8"));
  const sheet = rehearsalWorksheet(chain);
  const result = arg("--sage") ? compareSageRehearsal(chain, JSON.parse(readFileSync(arg("--sage"), "utf8"))) : null;
  if (arg("--write")) { writeFileSync(arg("--write"), sheet, { flag: "wx" }); console.log("Wrote " + arg("--write")); }
  else console.log(sheet);
  if (result) { console.log(JSON.stringify(result, null, 2)); process.exitCode = result.ok ? 0 : 1; }
}
