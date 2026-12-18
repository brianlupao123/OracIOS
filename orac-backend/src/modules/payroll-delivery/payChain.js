// Hours-to-payslip chain for ONE worker and ONE month. Pure and read-only.
// It checks that approved hours (via the existing payroll report + Pastel payroll CSV rows)
// and the imported payslip row describe the same worker, code and month.
// It never computes pay, rates, tax or currency: money is only read from the imported row.
const centsOf = (value) => Math.round(Number(value) * 100);

export function parsePastelPayrollRows(csv) {
  return String(csv || "").split(/\r?\n/).filter(Boolean).map((line) => {
    const [employee_code, date, type, hours, project = ""] = line.split(",");
    return { employee_code, date, type, hours: Number(hours), project };
  });
}

export function buildWorkerMonthChain({ month, workerId, user, employee, payrollCsv, batch }) {
  const problems = [];
  const fail = (code, message) => problems.push({ code, message });
  if (!/^\d{4}-\d{2}$/.test(String(month))) fail("MONTH_INVALID", "month must be YYYY-MM.");
  if (!employee || employee.technician_id !== workerId) fail("WORKER_NOT_IN_PAYROLL", "The payroll month has no row for this worker.");
  if (employee && employee.export_ready === false) fail("WORKER_NOT_EXPORT_READY", "The payroll row is not ready for export.");

  const row = batch?.rows?.find((item) => item.worker_id === workerId);
  if (!batch || batch.status !== "approved") fail("PAYSLIP_BATCH_NOT_APPROVED", "The imported pay batch is not approved.");
  if (!row) fail("PAYSLIP_ROW_MISSING", "The imported pay batch has no row for this worker.");
  if (batch && !(String(batch.period_start).slice(0, 7) === month && String(batch.period_end).slice(0, 7) === month)) {
    fail("PAYSLIP_PERIOD_MISMATCH", "The imported pay period is not exactly this month.");
  }
  if (row && user?.employee_code && row.employee_code !== user.employee_code) fail("EMPLOYEE_CODE_MISMATCH", "The pay row code differs from the worker's employee code.");
  const code = row?.employee_code || user?.employee_code || null;
  if (batch && !/^[A-Z]{3}$/.test(String(batch.currency || ""))) fail("CURRENCY_MISSING", "The imported batch has no valid currency.");

  const lines = parsePastelPayrollRows(payrollCsv).filter((line) => line.employee_code === code && String(line.date).startsWith(month));
  const hoursCents = lines.reduce((sum, line) => sum + centsOf(line.hours), 0);
  const dates = [...new Set(lines.map((line) => line.date))].sort();
  if (!lines.length) fail("WORKSHEET_EMPTY", "No approved Worksheet lines for this worker and month.");
  if (employee && hoursCents !== centsOf(employee.total_hours)) fail("HOURS_MISMATCH", "Worksheet lines do not add up to the payroll month total.");
  if (employee && dates.length !== employee.days_worked) fail("DAYS_MISMATCH", "Worksheet dates do not match days worked.");

  const byDate = dates.map((date) => ({
    date,
    hours: lines.filter((l) => l.date === date).reduce((s, l) => s + centsOf(l.hours), 0) / 100,
    jobs: [...new Set(lines.filter((l) => l.date === date).map((l) => l.project || "(no job)"))].sort()
  }));
  return {
    ok: problems.length === 0, problems, month, worker_id: workerId, employee_code: code,
    hours: { total: hoursCents / 100, days: dates.length },
    worksheet: { lines, by_date: byDate }, // hours only; no money in the Worksheet
    payslip: { batch_id: batch?.id ?? null, source_revision: batch?.source_revision ?? null, currency: batch?.currency ?? null }
  };
}
