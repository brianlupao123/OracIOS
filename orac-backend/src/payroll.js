// Technician payroll summary + Sage Pastel batch export - pure logic, no req/res.
//
// Finance pays technicians from the SAME certified hours the Worksheet register
// already holds. Nothing here re-keys, re-classifies or re-weights hours:
//   * Source  = lines of Worksheet registers whose status is Approved
//               (Supervisor-reviewed, all sign-offs, reconciled lineage).
//   * Month   = the calendar month of each line's WORK DATE. A register may span
//               a different period (or carry over dates), so lines are filtered
//               by date, not by register period.
//   * Hours   = the register's own Normal / 1.5 / 2.0 values, summed with the same
//               2-decimal rounding as computeTotals(). No weighting, no rates, no
//               amounts (the weighting formula is still owner decision OD-04).
//   * Same worker + date in two Approved registers: the hours are added together
//               only when the Timesheets behind them prove different work, i.e.
//               different Job Cards, different Timesheets, current versions, no
//               clashing times and no more than 24 hours. That is still one day
//               worked. Anything else (a copy, an older version of a revised
//               Timesheet, or a record whose job is unclear) is counted ONCE and
//               reported in `warnings`, never doubled.

import { APPROVED_EMPLOYEE_ROLES } from "./permissions.js";
import { EXCEPTION_CODES, REGISTER_STATUS, SOURCE_TYPES, normaliseName } from "./worksheetRegisterLogic.js";

const r2 = (n) => Math.round(Number(n) * 100) / 100;
export const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
export const isPayrollMonth = (v) => MONTH_PATTERN.test(String(v || ""));

const codeKey = (code) => String(code || "").trim().toUpperCase();

// Codes held by more than one employee record. Pastel would pay both people's hours to one of them.
export function sharedEmployeeCodes(users = []) {
  const seen = new Set();
  const shared = new Set();
  for (const user of users) {
    const key = APPROVED_EMPLOYEE_ROLES.includes(user.role) ? codeKey(user.employee_code) : "";
    if (!key) continue;
    if (seen.has(key)) shared.add(key);
    seen.add(key);
  }
  return shared;
}

/**
 * Derived payroll evidence readiness validator (Lane 5 Addendum E1).
 * Evaluates whether a worker would be export-ready or blocked in Sage Pastel payroll export.
 * Must produce identical decisions and blockers to computeMonthlyPayroll.
 */
export function evaluateWorkerPayrollReadiness(worker, { sharedCodes = new Set() } = {}) {
  const missing = [];
  if (!worker) {
    return { export_ready: false, export_blockers: ["Worker record not found"] };
  }
  const technicianId = worker.technician_id || worker.user_id || worker.id || null;
  const employeeCode = worker.employee_code || null;
  if (!technicianId) missing.push("Not linked to a Technician account");
  if (!employeeCode) missing.push("No employee code on file (national ID fallback is disabled)");
  else if (sharedCodes.has(codeKey(employeeCode))) missing.push(`Employee code ${employeeCode} is on more than one staff record. An Admin must correct it`);
  return {
    export_ready: missing.length === 0,
    export_blockers: missing
  };
}


// Pay codes are company-defined in Pastel Payroll; defaults can be overridden
// without a code change (process env), e.g. PASTEL_PAYCODE_OT15=OT1.5.
export function pastelPayCodes(env = process.env) {
  return {
    normal: env.PASTEL_PAYCODE_NORMAL || "NORMAL",
    ot_15: env.PASTEL_PAYCODE_OT15 || "OT15",
    ot_20: env.PASTEL_PAYCODE_OT20 || "OT20"
  };
}

export const PASTEL_HEADERS = ["EmployeeCode/ID", "Date", "PayCode", "Hours", "ProjectCode"];

function csvEscape(value) {
  let text = String(value ?? "");
  // Neutralise spreadsheet formulas in text cells; real numbers are untouched.
  if (typeof value !== "number" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// Dispatch number for a worksheet line, only when every counted Timesheet source
// points at the SAME dispatch. Mixed or non-Timesheet sources give "" (a cell's
// hours are a single total, so they cannot be split between jobs honestly).
function projectCodeFor(db, line) {
  const codes = new Set();
  for (const s of line.sources || []) {
    if (s.source_type !== "timesheet") return "";
    const ws = (db.field_worksheets || []).find((w) => w.id === s.record_id);
    const job = ws && (db.dispatch_cards || []).find((d) => d.id === ws.dispatch_card_id);
    if (!job?.dispatch_number) return "";
    codes.add(job.dispatch_number);
  }
  return codes.size === 1 ? [...codes][0] : "";
}

function monthOf(date) {
  return String(date || "").slice(0, 7);
}

const lineHours = (line) => r2(r2(line.normal || 0) + r2(line.ot_15 || 0) + r2(line.ot_20 || 0));

function minutesOf(time) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)/.exec(String(time || ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

// Every revision of one Timesheet shares the same first version.
function firstVersionId(timesheets, ws) {
  const visited = new Set();
  let current = ws;
  while (current.revises_worksheet_id && !visited.has(current.id)) {
    visited.add(current.id);
    const earlier = timesheets.get(current.revises_worksheet_id);
    if (!earlier) return current.revises_worksheet_id;
    current = earlier;
  }
  return current.root_worksheet_id || current.id;
}

// What the source records prove about one Worksheet line. `clear` means every
// source is a current Timesheet on a known Job Card; `replaced` means every
// source is a Timesheet that a later revision has replaced.
function lineEvidence(line, timesheets, jobs) {
  const sources = line.sources || [];
  const records = sources.map((s) => (s.source_type === SOURCE_TYPES.TIMESHEET ? timesheets.get(s.record_id) : null));
  const known = records.filter(Boolean);
  return {
    clear: sources.length > 0 && records.every((ws) => ws && !ws.superseded_by && jobs.has(ws.dispatch_card_id)),
    replaced: sources.length > 0 && records.every((ws) => ws?.superseded_by),
    versions: new Set(known.map((ws) => firstVersionId(timesheets, ws))),
    jobs: new Set(known.map((ws) => ws.dispatch_card_id)),
    times: known.map((ws) => ({ start: minutesOf(ws.start_time), end: minutesOf(ws.end_time) }))
  };
}

const isTimed = (t) => t.start !== null && t.end !== null && t.end > t.start;
const shares = (a, b) => [...a].some((x) => b.has(x));
const timesClash = (a, b) => a.some((x) => isTimed(x) && b.some((y) => isTimed(y) && x.start < y.end && y.start < x.end));

// Why `next` must not be added to a line already counted for the same worker and
// date; null when the records prove it is separate work.
function whyNotAdded(counted, next) {
  if (shares(counted.evidence.versions, next.evidence.versions)) return "Both come from the same Timesheet or a revision of it.";
  if (next.evidence.replaced) return "Its Timesheet was replaced by a later revision.";
  if (!next.entry.technician_id) return "This worker is matched by name only, so ORAC cannot confirm it is the same person.";
  if (!counted.evidence.clear || !next.evidence.clear) return "The records do not clearly show two different Job Cards.";
  if (shares(counted.evidence.jobs, next.evidence.jobs)) return "Both are for the same Job Card.";
  if (timesClash(counted.evidence.times, next.evidence.times)) return "The start and finish times overlap.";
  return null;
}

// Decides which lines count for ONE worker on ONE date. The first register still
// wins, except that a replaced Timesheet never wins over a current one.
function resolveWorkerDate(lines, warnings) {
  const ordered = [...lines.filter((l) => !l.evidence.replaced), ...lines.filter((l) => l.evidence.replaced)];
  const counted = [];
  for (const next of ordered) {
    let clash = null;
    for (const item of counted) {
      const reason = whyNotAdded(item, next);
      if (reason) { clash = { item, reason }; break; }
    }
    const total = r2(counted.reduce((sum, item) => sum + lineHours(item.line), 0) + lineHours(next.line));
    if (!clash && counted.length && total > 24) clash = { item: counted[0], reason: `Together they come to ${total} hours, which is more than 24.` };
    if (!clash) { counted.push(next); continue; }
    warnings.push({
      code: "DUPLICATE_WORKER_DATE",
      message: `${next.entry.display_name} on ${next.line.date} is in both ${clash.item.reference} and ${next.reference}. Counted once (${clash.item.reference}). ${lineHours(next.line)} hours from ${next.reference} were not added. ${clash.reason} Please check.`
    });
  }
  // One Worksheet can already combine several Job Cards, so look at the jobs, not the lines.
  const jobs = new Set(counted.flatMap((item) => [...item.evidence.jobs]).filter(Boolean));
  if (jobs.size > 1 && !counted.every((item) => item.evidence.times.every(isTimed))) {
    const total = r2(counted.reduce((sum, item) => sum + lineHours(item.line), 0));
    warnings.push({
      code: EXCEPTION_CODES.MULTIPLE_JOBS_SAME_DATE,
      message: `${counted[0].entry.display_name} on ${counted[0].line.date} worked on different Job Cards in ${counted.map((item) => item.reference).join(" and ")}. The hours were added together (${total} hours), but start and finish times are not recorded on all of them. Please check the total is real.`
    });
  }
  return counted;
}

// -> { month, basis, employees: [...], totals, warnings, source_registers }
export function computeTechnicianPayroll(db, month) {
  const registers = (db.worksheet_registers || [])
    .filter((r) => r.status === REGISTER_STATUS.APPROVED)
    .slice()
    .sort((a, b) => String(a.period?.start || "").localeCompare(String(b.period?.start || "")) || String(a.id).localeCompare(String(b.id)));

  const warnings = [];
  const workerDates = new Map(); // identity|date -> every Approved line for that worker and date
  const byEmployee = new Map();
  const usedRegisters = new Set();
  const timesheets = new Map((db.field_worksheets || []).map((ws) => [ws.id, ws]));
  const jobs = new Set((db.dispatch_cards || []).map((d) => d.id));

  for (const reg of registers) {
    const rosterByKey = new Map((reg.roster || []).map((r) => [r.key, r]));
    for (const line of reg.lines || []) {
      if (monthOf(line.date) !== month) continue;
      const entry = rosterByKey.get(line.roster_key);
      if (!entry) continue;
      const identity = entry.technician_id ? `t:${entry.technician_id}` : `n:${normaliseName(entry.display_name)}`;
      const cellKey = `${identity}|${line.date}`;
      if (!workerDates.has(cellKey)) workerDates.set(cellKey, []);
      workerDates.get(cellKey).push({ identity, entry, line, reference: reg.reference || reg.id, evidence: lineEvidence(line, timesheets, jobs) });
    }
  }

  for (const lines of workerDates.values()) {
    for (const { identity, entry, line, reference } of resolveWorkerDate(lines, warnings)) {
      usedRegisters.add(reference);

      let emp = byEmployee.get(identity);
      if (!emp) {
        const user = entry.technician_id ? (db.users || []).find((u) => u.id === entry.technician_id) : null;
        emp = {
          technician_id: entry.technician_id || null,
          full_name: user?.name || entry.display_name,
          national_id: user?.national_id || null,
          employee_code: user?.employee_code || null,
          trade: user?.trade || null,
          normal_hours: 0, overtime_15_hours: 0, overtime_20_hours: 0, total_hours: 0,
          days: new Set(),
          daily: []
        };
        byEmployee.set(identity, emp);
      }
      const n = r2(line.normal || 0); const a = r2(line.ot_15 || 0); const b = r2(line.ot_20 || 0);
      emp.normal_hours = r2(emp.normal_hours + n);
      emp.overtime_15_hours = r2(emp.overtime_15_hours + a);
      emp.overtime_20_hours = r2(emp.overtime_20_hours + b);
      emp.total_hours = r2(emp.normal_hours + emp.overtime_15_hours + emp.overtime_20_hours);
      if (n + a + b > 0) emp.days.add(line.date);
      emp.daily.push({ date: line.date, normal: n, ot_15: a, ot_20: b, project_code: projectCodeFor(db, line) });
    }
  }

  const sharedCodes = sharedEmployeeCodes(db.users);
  const employees = [...byEmployee.values()]
    .map((e) => {
      const payrollCode = e.employee_code || null;
      const readiness = evaluateWorkerPayrollReadiness(e, { sharedCodes });
      return {
        technician_id: e.technician_id,
        full_name: e.full_name,
        national_id: e.national_id,
        employee_code: e.employee_code,
        payroll_code: payrollCode,
        trade: e.trade,
        normal_hours: e.normal_hours,
        overtime_15_hours: e.overtime_15_hours,
        overtime_20_hours: e.overtime_20_hours,
        total_hours: e.total_hours,
        days_worked: e.days.size,
        export_ready: readiness.export_ready,
        export_blockers: readiness.export_blockers,
        daily: e.daily.sort((x, y) => x.date.localeCompare(y.date))
      };
    })
    .sort((x, y) => x.full_name.localeCompare(y.full_name));

  const totals = employees.reduce((t, e) => ({
    normal_hours: r2(t.normal_hours + e.normal_hours),
    overtime_15_hours: r2(t.overtime_15_hours + e.overtime_15_hours),
    overtime_20_hours: r2(t.overtime_20_hours + e.overtime_20_hours),
    total_hours: r2(t.total_hours + e.total_hours),
    days_worked: t.days_worked + e.days_worked
  }), { normal_hours: 0, overtime_15_hours: 0, overtime_20_hours: 0, total_hours: 0, days_worked: 0 });

  return {
    month,
    basis: "Approved Worksheet registers, by work date",
    hours_only: true,
    employees,
    totals,
    warnings,
    source_registers: [...usedRegisters].sort()
  };
}

// Pastel batch: one row per employee x date x pay code with hours > 0.
export function buildPastelPayrollCsv(payroll, { header = true, codes = pastelPayCodes() } = {}) {
  const rows = header ? [PASTEL_HEADERS] : [];
  for (const emp of payroll.employees) {
    for (const d of emp.daily) {
      for (const [bucket, hours] of [["normal", d.normal], ["ot_15", d.ot_15], ["ot_20", d.ot_20]]) {
        if (!(hours > 0)) continue;
        rows.push([emp.payroll_code, d.date, codes[bucket], hours.toFixed(2), d.project_code || ""]);
      }
    }
  }
  return rows.map((row) => row.map(csvEscape).join(",")).join("\r\n") + "\r\n";
}

// Internal labour cost computation (for commercial margin analysis and Finance reconciliation).
// Takes a payroll summary and a rate card (hourly base rate per trade or technician),
// applying standard OT multipliers (1.5x for OT15, 2.0x for OT20).
// Fails closed: missing rates throw an Error rather than silently defaulting.
export function computeLabourCost(payroll, rateCard = {}, { ot_15_multiplier = 1.5, ot_20_multiplier = 2.0 } = {}) {
  const m15 = Number(ot_15_multiplier);
  const m20 = Number(ot_20_multiplier);
  if (!Number.isFinite(m15) || m15 <= 0 || !Number.isFinite(m20) || m20 <= 0) {
    throw new Error("Invalid overtime multipliers: multipliers must be finite numbers greater than zero.");
  }

  let totalCost = 0;
  const byEmployee = [];

  for (const emp of payroll.employees || []) {
    const rawRate = rateCard[emp.technician_id] ?? (emp.trade ? rateCard[emp.trade] : undefined);
    if (rawRate === undefined || rawRate === null || rawRate === "") {
      throw new Error(`Missing wage rate for technician ${emp.technician_id} (trade: ${emp.trade || "unspecified"}). A configured Finance rate is required.`);
    }
    const numRate = Number(rawRate);
    if (!Number.isFinite(numRate) || numRate <= 0) {
      throw new Error(`Invalid wage rate (${rawRate}) for technician ${emp.technician_id}: wage rates must be finite numbers greater than zero.`);
    }
    const normalCost = r2(emp.normal_hours * numRate);
    const ot15Cost = r2(emp.overtime_15_hours * (numRate * m15));
    const ot20Cost = r2(emp.overtime_20_hours * (numRate * m20));
    const empTotal = r2(normalCost + ot15Cost + ot20Cost);
    totalCost = r2(totalCost + empTotal);
    byEmployee.push({
      technician_id: emp.technician_id,
      trade: emp.trade,
      base_rate: numRate,
      normal_cost: normalCost,
      ot_15_cost: ot15Cost,
      ot_20_cost: ot20Cost,
      total_cost: empTotal
    });
  }

  return { total_cost: totalCost, employees: byEmployee };
}
