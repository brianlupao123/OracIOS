// The payroll report carries approved hours only. Until Finance's approved pay rates
// reach the screen from the server, no payout may be opened, generated or printed from it.
// Fictional data only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const require_ = createRequire(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));

function sourceFiles(dir = path.join(root, "src")) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((item) => {
    const full = path.join(dir, item.name);
    if (item.isDirectory()) return sourceFiles(full);
    return /\.(jsx?|css)$/.test(item.name) ? [full] : [];
  });
}

// Renders the real payroll panel as it looks once the report has loaded. Effects do not run in a
// static render, so the report is handed to the panel's own state in place of the API reply.
async function renderLoadedPanel(role, report) {
  const { buildSync } = require_("esbuild");
  const dir = fs.mkdtempSync(path.join(root, ".orac-ssr-statement-"));
  try {
    const panel = path.join(dir, "Panel.jsx");
    const source = fs.readFileSync(path.join(root, "src/components/TechnicianPayrollPanel.jsx"), "utf8")
      .replace("useState(null)", `useState(${JSON.stringify(report)})`)
      .replace("useState(true)", "useState(false)")
      .replace(/from "(\.\.?\/[^"]+)"/g, (_, rel) => `from ${JSON.stringify(path.resolve(root, "src/components", rel))}`);
    fs.writeFileSync(panel, source);
    const entry = path.join(dir, "entry.jsx");
    fs.writeFileSync(entry, `
      import React from "react";
      import { renderToStaticMarkup } from "react-dom/server";
      import Panel from "./Panel.jsx";
      export const html = renderToStaticMarkup(<Panel user={{ role: ${JSON.stringify(role)} }} />);
    `);
    const out = path.join(dir, "entry.mjs");
    buildSync({
      entryPoints: [entry], outfile: out, bundle: true, format: "esm", platform: "node", jsx: "automatic",
      external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"], absWorkingDir: root, logLevel: "silent",
      define: { "import.meta.env": JSON.stringify({ PROD: false }) }
    });
    return (await import(pathToFileURL(out).href)).html;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const REPORT = {
  month: "2026-12",
  totals: { normal_hours: 7, overtime_15_hours: 1, overtime_20_hours: 0, total_hours: 8, days_worked: 1 },
  warnings: [{ code: "MULTIPLE_JOBS_SAME_DATE", message: "Fictional note for Finance." }],
  // Rate fields are included on purpose: they must not bring a payout back.
  employees: [{
    technician_id: "t1", full_name: "Fictional Worker", national_id: "fictional-id", employee_code: "260001", trade: "Fitter",
    normal_hours: 7, overtime_15_hours: 1, overtime_20_hours: 0, total_hours: 8, days_worked: 1,
    export_ready: true, export_blockers: [], hourly_rate: 2.5, ot_15_rate: 3.75, ot_20_rate: 5
  }]
};

test("no screen, component or style can open, build or print a contractor payout", () => {
  const files = sourceFiles();
  assert.ok(files.length > 100, "the scan must really cover src");
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(text, /ContractorStatementModal|contractor-statement-sheet|CERTIFIED PAYOUT|Payout Statement|Agreed Rate \(USD\)/i, path.relative(root, file));
  }
});

for (const role of ["Finance", "Admin", "Management"]) {
  test(`${role} sees approved hours and a plain message, and no pay amount`, async () => {
    const html = await renderLoadedPanel(role, REPORT);
    assert.match(html, /Contractor Statements are not available/);
    assert.match(html, /cannot show how much a worker is owed/);
    assert.match(html, /Fictional Worker/);
    assert.match(html, /Fictional note for Finance\./, "report notes stay visible");
    assert.match(html, /data-evidence="pastel-payroll-export"/, "the hours export stays");
    assert.doesNotMatch(html, />\s*Statement\s*</);
    assert.doesNotMatch(html, /\$\s?\d/);
    assert.doesNotMatch(html, /2\.50|1\.06|3\.75|Payout|EcoCash/i);
    const headings = (html.match(/<th\b/g) || []).length;
    const cells = (html.split("<tbody")[1].match(/<td\b/g) || []).length;
    assert.equal(headings, 8);
    assert.equal(cells, headings, "each row lines up with the headings");
  });
}

test("Management still cannot export; Finance keeps the payslip tools", async () => {
  const management = await renderLoadedPanel("Management", REPORT);
  assert.match(management, /Only Finance and Admin can export to Pastel\./);
  const panel = fs.readFileSync(path.join(root, "src/components/TechnicianPayrollPanel.jsx"), "utf8");
  assert.match(panel, /user\.role === "Finance" && <>\s*<PayslipImportPreview \/>\s*<PayslipDeliveryReconciliation \/>/);
});
