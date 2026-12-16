// Finance reads and confirms the report's notes before downloading the Pastel review file, and a
// blocked employee is explained by what is really missing. Fictional data only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { pastelExportState, payrollBlockerText } from "../src/payrollModel.js";

const require_ = createRequire(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));
const MONTH = "2026-12";

// Builds and runs real source in memory, so the test writes nothing into the checkout.
function load(contents, dir) {
  const { outputFiles: [{ text }] } = require_("esbuild").buildSync({
    stdin: { contents, loader: "jsx", resolveDir: path.join(root, dir) }, write: false, bundle: true, format: "cjs", platform: "node",
    jsx: "automatic", external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"], absWorkingDir: root, logLevel: "silent",
    define: { "import.meta.env": JSON.stringify({ PROD: false, VITE_API_BASE_URL: "/api" }) }
  });
  const module = { exports: {} };
  new Function("require", "module", "exports", text)(require_, module, module.exports);
  return module.exports;
}

// Effects do not run in a static render, so the loaded report (and the tick) are handed to the
// panel's own state in place of the API reply and the click.
function render(role, report, { confirmed = "" } = {}) {
  let source = fs.readFileSync(path.join(root, "src/components/TechnicianPayrollPanel.jsx"), "utf8");
  for (const [from, to] of [
    ["const [report, setReport] = useState(null)", `const [report, setReport] = useState(${JSON.stringify(report)})`],
    ["const [loading, setLoading] = useState(true)", "const [loading, setLoading] = useState(false)"],
    ["useState(defaultPayrollMonth())", `useState("${MONTH}")`],
    ["const [confirmedToken, setConfirmedToken] = useState(\"\")", `const [confirmedToken, setConfirmedToken] = useState("${confirmed}")`]
  ]) {
    assert.ok(source.includes(from), from);
    source = source.replace(from, to);
  }
  return load(`${source}
    import { renderToStaticMarkup } from "react-dom/server";
    export const html = renderToStaticMarkup(<TechnicianPayrollPanel user={{ role: ${JSON.stringify(role)} }} />);`, "src/components").html;
}

const worker = (over = {}) => ({
  technician_id: "t1", full_name: "Fictional Worker", national_id: "fictional", employee_code: "260001", trade: "Fitter",
  normal_hours: 7, overtime_15_hours: 0, overtime_20_hours: 0, total_hours: 7, days_worked: 1, export_ready: true, export_blockers: [], ...over
});
const report = (over = {}) => ({
  month: MONTH, review_token: "token-1", employees: [worker()], warnings: [{ code: "MULTIPLE_JOBS_SAME_DATE", message: "Fictional note to check." }],
  totals: { normal_hours: 7, overtime_15_hours: 0, overtime_20_hours: 0, total_hours: 7, days_worked: 1 }, ...over
});
const button = (html) => /<button[^>]*data-evidence="pastel-payroll-export"[^>]*>/.exec(html)[0];
const tick = (html) => /<input[^>]*data-evidence="payroll-notes-confirm"[^>]*>/.exec(html)?.[0];

test("the download waits for the notes to be confirmed, and only then", () => {
  const waiting = pastelExportState(report(), "Finance", MONTH, false);
  assert.equal(waiting.enabled, false);
  assert.match(waiting.reason, /Read the notes below and tick the box/);
  assert.equal(pastelExportState(report(), "Finance", MONTH, true).enabled, true);
  assert.equal(pastelExportState(report({ warnings: [] }), "Finance", MONTH).enabled, true, "no notes, nothing to confirm");
  assert.equal(pastelExportState(report(), "Management", MONTH, true).enabled, false, "confirming gives no new permission");
  const blocked = pastelExportState(report({ employees: [worker({ export_ready: false, employee_code: null })] }), "Finance", MONTH, true);
  assert.match(blocked.reason, /cannot be exported until fixed/, "confirming does not clear a blocked employee");
});

test("Finance and Admin see the notes and a tick box before downloading; Management only reads them", () => {
  for (const role of ["Finance", "Admin"]) {
    const html = render(role, report());
    assert.match(html, /Check these before you download:/);
    assert.match(html, /Fictional note to check\./);
    assert.match(html, /I have read these notes and checked the hours\./);
    assert.match(button(html), /disabled/);
    assert.doesNotMatch(tick(html), /checked=""/, "never ticked for the user");
  }
  const management = render("Management", report());
  assert.match(management, /Fictional note to check\./);
  assert.equal(tick(management), undefined);
});

test("the tick belongs to one version of the report", () => {
  const same = render("Finance", report(), { confirmed: "token-1" });
  assert.match(tick(same), /checked=""/);
  assert.doesNotMatch(button(same), /disabled=""/);
  const changed = render("Finance", report({ review_token: "token-2" }), { confirmed: "token-1" });
  assert.doesNotMatch(tick(changed), /checked=""/);
  assert.match(button(changed), /disabled=""/);
});

test("a blocked employee is explained by the missing worker link or the missing employee code", () => {
  const unlinked = worker({ technician_id: null, employee_code: null, full_name: "Sam Contractor", export_ready: false, export_blockers: ["Not linked to a Technician account", "No employee code on file (national ID fallback is disabled)"] });
  const noCode = worker({ employee_code: null, export_ready: false, export_blockers: ["No employee code on file (national ID fallback is disabled)"] });
  assert.match(payrollBlockerText(unlinked), /not linked to a worker record in ORAC\. HR must confirm who this is/);
  assert.match(payrollBlockerText(noCode), /no employee code\. Finance must confirm the code used in Pastel Payroll/);

  const html = render("Finance", report({ employees: [unlinked, noCode] }));
  const box = /data-evidence="payroll-blockers"[\s\S]*?<\/ul>/.exec(html)[0];
  assert.match(box, /Sam Contractor: This name is not linked/);
  assert.match(box, /Fictional Worker: This worker has no employee code/);
  assert.doesNotMatch(box, /national ID/i, "a national ID does not unblock the file");
  assert.equal(tick(html), undefined, "no confirmation is offered while the file is blocked");
});

test("the request sends the confirmation only when given, and keeps the server's error code", async () => {
  const { reports } = load('export { reports } from "./client.js";', "src/api");
  const urls = [];
  const saved = ["fetch", "localStorage"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  globalThis.fetch = async (url) => {
    urls.push(String(url).replace(/^.*\/exports/, "/exports"));
    return new Response(JSON.stringify({ success: false, code: "PAYROLL_REVIEW_CHANGED", message: "Changed." }), { status: 409 });
  };
  try {
    for (const options of [undefined, { reviewToken: "a b", notesConfirmed: false }, { reviewToken: "a b", notesConfirmed: true }]) {
      await assert.rejects(reports.downloadPastelPayroll(MONTH, options), (e) => e.code === "PAYROLL_REVIEW_CHANGED" && e.message === "Changed.");
    }
  } finally {
    for (const [key, original] of saved) { if (original) Object.defineProperty(globalThis, key, original); else delete globalThis[key]; }
  }
  assert.deepEqual(urls, [
    `/exports/pastel-payroll.csv?month=${MONTH}`,
    `/exports/pastel-payroll.csv?month=${MONTH}&review_token=a%20b`,
    `/exports/pastel-payroll.csv?month=${MONTH}&review_token=a%20b&notes_confirmed=1`
  ]);
});
