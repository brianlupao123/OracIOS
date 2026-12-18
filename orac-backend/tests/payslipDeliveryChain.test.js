// Pure checks for the hours -> Worksheet -> payslip chain, secrets, mock SMTP and Sage rehearsal.
// Fictional data. The end-to-end version with the real payroll code is payslipDeliveryEndToEnd.test.js.
import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { buildWorkerMonthChain, parsePastelPayrollRows } from "../src/modules/payroll-delivery/payChain.js";
import { passwordProblems, separationProblems } from "../src/modules/payroll-delivery/payslipSecrets.js";
import { startMockSmtp, parseCaptured } from "../src/modules/payroll-delivery/mockSmtp.js";
import { rehearsalWorksheet, compareSageRehearsal } from "../src/modules/payroll-delivery/sageRehearsal.js";

// Same row shape the existing technicianPayrollTwoJobs test asserts for buildPastelPayrollCsv.
const CSV = "260001,2026-12-07,NORMAL,3.00,JOB-A\r\n260001,2026-12-07,NORMAL,4.00,JOB-B\r\n260002,2026-12-07,NORMAL,6.00,JOB-B\r\n";
const employee = { technician_id: "u_tech1", total_hours: 7, days_worked: 1, export_ready: true };
const batch = () => ({ id: "pb1", status: "approved", source_revision: 3, currency: "USD", period_start: "2026-12-01", period_end: "2026-12-31",
  rows: [{ worker_id: "u_tech1", employee_code: "260001", gross_minor: 9000, deductions_minor: 0, net_minor: 9000 }, { worker_id: "u_tech2", employee_code: "260002", gross_minor: 1, deductions_minor: 0, net_minor: 1 }] });
const input = (over = {}) => ({ month: "2026-12", workerId: "u_tech1", user: { employee_code: "260001" }, employee, payrollCsv: CSV, batch: batch(), ...over });
const codes = (c) => c.problems.map((p) => p.code);

test("3 h + 4 h from two Job Cards on one date: one worker, one day, 7 hours, own lines only", () => {
  const chain = buildWorkerMonthChain(input());
  assert.deepEqual(chain.problems, []);
  assert.deepEqual(chain.hours, { total: 7, days: 1 });
  assert.deepEqual(chain.worksheet.by_date, [{ date: "2026-12-07", hours: 7, jobs: ["JOB-A", "JOB-B"] }]);
  assert.equal(chain.worksheet.lines.length, 2);
  assert.ok(chain.worksheet.lines.every((l) => l.employee_code === "260001"), "the other worker's row is not in this Worksheet");
  assert.equal(JSON.stringify(chain.worksheet).includes("minor"), false, "no money in the Worksheet");
  assert.equal(chain.payslip.currency, "USD");
});

test("the chain refuses mismatches instead of guessing", () => {
  const cases = [
    [{ employee: { ...employee, total_hours: 8 } }, "HOURS_MISMATCH"],
    [{ employee: { ...employee, days_worked: 2 } }, "DAYS_MISMATCH"],
    [{ employee: null }, "WORKER_NOT_IN_PAYROLL"],
    [{ employee: { ...employee, export_ready: false } }, "WORKER_NOT_EXPORT_READY"],
    [{ user: { employee_code: "999999" } }, "EMPLOYEE_CODE_MISMATCH"],
    [{ workerId: "u_ghost", employee: { ...employee, technician_id: "u_ghost" } }, "PAYSLIP_ROW_MISSING"],
    [{ batch: { ...batch(), status: "pending" } }, "PAYSLIP_BATCH_NOT_APPROVED"],
    [{ batch: { ...batch(), period_end: "2027-01-31" } }, "PAYSLIP_PERIOD_MISMATCH"],
    [{ batch: { ...batch(), currency: "" } }, "CURRENCY_MISSING"],
    [{ payrollCsv: "" }, "WORKSHEET_EMPTY"],
    [{ month: "Dec" }, "MONTH_INVALID"]
  ];
  for (const [over, code] of cases) assert.ok(codes(buildWorkerMonthChain(input(over))).includes(code), code);
  assert.equal(parsePastelPayrollRows("").length, 0);
});

test("password strength and attendance-PIN separation", () => {
  const strong = "Qm8x_Kp2VnR4tYb7LwZc3HdJ"; // fictional
  assert.deepEqual(passwordProblems(strong), []);
  for (const weak of ["123456", "aaaaaaaaaaaaaaaaaaaaaaaaaaaa", "short-pass", "has space in it 1234567890", undefined]) assert.ok(passwordProblems(weak).length > 0, String(weak));
  assert.deepEqual(separationProblems({ password: strong, pin: "739104", haystacks: { db: JSON.stringify({ pin_hash: "x" }) } }), []);
  assert.ok(separationProblems({ password: "x739104" + strong, pin: "739104" }).includes("PASSWORD_CONTAINS_PIN"));
  assert.ok(separationProblems({ password: strong, pin: "739104", haystacks: { db: "...739104..." } }).includes("PIN_LEAKED_IN_DB"));
  assert.ok(separationProblems({ password: strong, pin: "739104", haystacks: { mail: "pw " + strong } }).includes("PASSWORD_LEAKED_IN_MAIL"));
  assert.ok(separationProblems({ password: strong }).includes("PIN_NOT_SUPPLIED"));
});

test("mock SMTP sink captures a message and its attachment on loopback only", async () => {
  const sink = await startMockSmtp();
  try {
    assert.equal(sink.host, "127.0.0.1");
    const pdf = Buffer.from("%PDF-1.7 fictional");
    const mime = ["From: a@example.invalid", "To: w@example.invalid", "Subject: Test", "Content-Type: multipart/mixed; boundary=\"B\"", "", "--B", "Content-Type: text/plain", "", "hello", "--B",
      "Content-Type: application/pdf; name=\"PAY-1.pdf\"", "Content-Transfer-Encoding: base64", "Content-Disposition: attachment; filename=\"PAY-1.pdf\"", "", pdf.toString("base64"), "--B--", ""].join("\r\n");
    await new Promise((resolve, reject) => {
      const s = net.connect(sink.port, sink.host);
      const script = ["EHLO t", "MAIL FROM:<a@example.invalid>", "RCPT TO:<w@example.invalid>", "DATA", mime + "\r\n.", "QUIT"];
      let i = 0;
      s.on("data", () => { if (i < script.length) s.write(script[i++] + "\r\n"); });
      s.on("close", resolve); s.on("error", reject);
    });
    assert.equal(sink.messages.length, 1);
    assert.deepEqual(sink.messages[0].rcpt, ["w@example.invalid"]);
    const parsed = parseCaptured(sink.messages[0].raw);
    assert.equal(parsed.headers.subject, "Test");
    assert.deepEqual(parsed.attachments.map((a) => [a.filename, a.content.equals(pdf)]), [["PAY-1.pdf", true]]);
  } finally { await sink.close(); }
});

test("Sage rehearsal worksheet and comparison are read-only and report differences", () => {
  const chain = buildWorkerMonthChain(input());
  const sheet = rehearsalWorksheet(chain).trim().split("\r\n");
  assert.equal(sheet.length, 4);
  assert.match(sheet.at(-1), /^TOTAL,,,,7\.00/);
  const sage = [{ employee_code: "260001", date: "2026-12-07", type: "NORMAL", project: "JOB-A", hours: 3 }, { employee_code: "260001", date: "2026-12-07", type: "NORMAL", project: "JOB-B", hours: 4 }];
  const same = compareSageRehearsal(chain, sage, { oracGrossMinor: 9000, sageGrossMinor: 9000 });
  assert.deepEqual([same.ok, same.posting, same.mode], [true, false, "read_only_rehearsal"]);
  const off = compareSageRehearsal(chain, [sage[0]], { oracGrossMinor: 9000, sageGrossMinor: 8900 });
  assert.equal(off.ok, false);
  assert.deepEqual(off.differences.map((d) => d.line).slice(-1), ["gross_minor"]);
  assert.equal(off.differences.length, 2);
});
