import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  defaultPayrollMonth, isPayrollMonth, canViewPayroll, canExportPayroll, pastelExportState, formatHours
} from "../src/payrollModel.js";
import { buildUserPayload } from "../src/adminUserFormModel.js";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("default month is the month that just finished, including across a year boundary", () => {
  assert.equal(defaultPayrollMonth(new Date("2026-11-03T10:00:00Z")), "2026-10");
  assert.equal(defaultPayrollMonth(new Date("2027-01-15T10:00:00Z")), "2026-12");
});

test("month validation matches the server (YYYY-MM only)", () => {
  assert.equal(isPayrollMonth("2026-10"), true);
  for (const bad of ["2026-13", "2026-1", "2026-10-01", "", null]) assert.equal(isPayrollMonth(bad), false);
});

test("Finance, Admin and Management may view; only Finance and Admin may export", () => {
  for (const role of ["Finance", "Admin", "Management"]) assert.equal(canViewPayroll(role), true);
  for (const role of ["Operations", "Supervisor", "Sales", "Technician", "Client Viewer"]) assert.equal(canViewPayroll(role), false);
  assert.equal(canExportPayroll("Finance"), true);
  assert.equal(canExportPayroll("Admin"), true);
  assert.equal(canExportPayroll("Management"), false);
});

test("Pastel export button state explains why it is disabled", () => {
  const ok = { employees: [{ export_ready: true }, { export_ready: true }] };
  assert.deepEqual(pastelExportState(ok, "Finance", "2026-10"), { enabled: true, reason: "" });
  assert.equal(pastelExportState(ok, "Management", "2026-10").enabled, false);
  assert.equal(pastelExportState({ employees: [] }, "Finance", "2026-10").enabled, false);
  assert.equal(pastelExportState(null, "Finance", "2026-10").enabled, false);
  assert.equal(pastelExportState(ok, "Finance", "").enabled, false);
  const blocked = pastelExportState({ employees: [{ export_ready: true }, { export_ready: false }] }, "Finance", "2026-10");
  assert.equal(blocked.enabled, false);
  assert.match(blocked.reason, /1 employee cannot be exported/);
});

test("hours display keeps two decimals without float noise", () => {
  assert.equal(formatHours(16.25), "16.25");
  assert.equal(formatHours(8), "8");
  assert.equal(formatHours(0.1 + 0.2), "0.3");
  assert.equal(formatHours(undefined), "-");
});

test("Reports page offers the Technician Payroll tab to Finance, Admin and Management only", () => {
  const page = read("src/pages/ReportsPage.jsx");
  assert.match(page, /key: "technician-payroll", label: "Technician Payroll", roles: \["Admin", "Management", "Finance"\]/);
  assert.match(page, /<TechnicianPayrollPanel user=\{user\} \/>/);
  // The payroll tab does not use the generic JSON-to-CSV button.
  assert.match(page, /active !== PAYROLL_TAB && <button/);
});

test("Payroll panel shows the required columns and the Pastel export button", () => {
  const panel = read("src/components/TechnicianPayrollPanel.jsx");
  for (const col of ["Full name", "National ID", "Trade", "Normal hours", "Overtime 1.5 hours", "Overtime 2.0 hours", "Total hours", "Days worked"]) {
    assert.ok(panel.includes(`"${col}"`), `missing column ${col}`);
  }
  assert.match(panel, /Export to Sage Pastel Payroll \(CSV\)/);
  assert.match(panel, /reports\.downloadPastelPayroll\(month, \{ reviewToken: report\.review_token, notesConfirmed \}\)/);
  assert.match(panel, /Hours only: no rates or amounts/);
});

test("API client calls the payroll report and the Pastel export endpoints", () => {
  const client = read("src/api/client.js");
  assert.match(client, /\/reports\/technician-payroll\?month=/);
  assert.match(client, /downloadCsv\(`\/exports\/pastel-payroll\.csv\?month=/);
});

test("Admin user form captures national ID and employee code, blank as null", () => {
  // The form lives in AdminUserFormModal; blank-to-null cleaning lives in src/lib/adminUserForm.js via adminUserFormModel.
  const admin = read("src/components/AdminUserFormModal.jsx");
  assert.match(admin, /name="national_id"/);
  assert.match(admin, /name="employee_code"/);
  assert.match(admin, /name="ecocash_number"/);
  assert.doesNotMatch(admin, /name="assigned_site"|name="hourly_rate"|name="ot_15_rate"|name="ot_20_rate"/);

  const blankTech = buildUserPayload({ name: "Tech A", email: "tech@orac.invalid", national_id: "   ", employee_code: "" }, { role: "Technician" });
  assert.equal(blankTech.national_id, null);
  assert.equal(blankTech.employee_code, null);

  const filledTech = buildUserPayload({ name: "Tech A", email: "tech@orac.invalid", national_id: " 63-123456A ", employee_code: " EMP-009 " }, { role: "Technician" });
  assert.equal(filledTech.national_id, "63-123456A");
  assert.equal(filledTech.employee_code, "EMP-009");

  const nonTech = buildUserPayload({ name: "Sales A", email: "sales@orac.invalid", national_id: "63-123456A", employee_code: "EMP-009" }, { role: "Sales" });
  assert.equal("national_id" in nonTech, false);
  assert.equal(nonTech.employee_code, "EMP-009");
  const external = buildUserPayload({ employee_code: "EMP-009" }, { role: "Client Viewer" });
  assert.equal("employee_code" in external, false);
});

test("Admin form keeps blank hidden payroll/contact data unchanged and maps legacy phone field", () => {
  const body = buildUserPayload({ national_id: "", employee_code: "EMP-01", phone_number: "077 000 0000", bank_account: "" }, {
    role: "Technician", isEdit: true, loadedFields: ["employee_code", "trade"]
  });
  assert.equal(body.employee_code, "EMP-01");
  assert.ok(!("national_id" in body));
  assert.equal(body.ecocash_number, "077 000 0000");
  assert.ok(!("phone_number" in body));
  assert.ok(!("bank_account" in body));
});
