import React, { useEffect, useState } from "react";
import { reports } from "../api/client.js";
import DataTable from "./DataTable.jsx";
import StatCard from "./StatCard.jsx";
import { ErrorBanner } from "./PageStates.jsx";
import Input from "./ui/Input.jsx";
import Notice from "./ui/Notice.jsx";
import { canExportPayroll, defaultPayrollMonth, isPayrollMonth, pastelExportState, payrollBlockerText, formatHours } from "../payrollModel.js";
import PayslipImportPreview from "./PayslipImportPreview.jsx";
import PayslipDeliveryReconciliation from "./PayslipDeliveryReconciliation.jsx";

// Technician Payroll Summary: certified Worksheet hours per technician for a month,
// with a one-click payroll review export. Non-posting review file: it never changes a Worksheet.
export default function TechnicianPayrollPanel({ user }) {
  const [month, setMonth] = useState(defaultPayrollMonth());
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  // The report the user confirmed. A changed report has a new token, so the tick clears itself.
  const [confirmedToken, setConfirmedToken] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!isPayrollMonth(month)) { setReport(null); setLoading(false); return undefined; }
    let cancelled = false;
    setLoading(true); setError("");
    reports.technicianPayroll(month)
      .then((result) => { if (!cancelled) setReport(result); })
      .catch((err) => { if (!cancelled) { setReport(null); setError(err.message); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [month, reload]);

  const notesConfirmed = Boolean(report?.review_token) && confirmedToken === report.review_token;
  const exportState = pastelExportState(report, user.role, month, notesConfirmed);

  async function handleExport() {
    if (!exportState.enabled || exporting) return;
    setExporting(true); setExportError("");
    try { await reports.downloadPastelPayroll(month, { reviewToken: report.review_token, notesConfirmed }); }
    catch (err) {
      setExportError(err.message || "The Pastel export could not be downloaded.");
      // The records changed after this page loaded: show the current report so it can be checked again.
      if (["PAYROLL_REVIEW_CHANGED", "PAYROLL_NOTES_NOT_CONFIRMED"].includes(err.code)) setReload((n) => n + 1);
    }
    finally { setExporting(false); }
  }

  const employees = report?.employees || [];
  const totals = report?.totals;
  const blocked = employees.filter((e) => !e.export_ready);

  return (
    <div data-evidence="technician-payroll" className="space-y-5 py-2">
      <section aria-labelledby="payroll-title" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="payroll-title" className="text-sm font-semibold text-gray-700">Technician Payroll Summary</h2>
            <p className="mt-1 text-sm text-gray-600">Certified hours from approved Worksheets, grouped by work date. Hours only: no rates or amounts. Non-posting review export.</p>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-sm font-medium text-gray-700">
              <span className="mb-1 block">Month</span>
              <input type="month" value={month} onChange={(e) => { setMonth(e.target.value); setExportError(""); }} className="min-h-11 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm" />
            </label>
            <button type="button" onClick={handleExport} disabled={!exportState.enabled || loading || exporting} data-evidence="pastel-payroll-export" className="min-h-11 rounded-lg bg-orac-blue px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-sky-500 disabled:opacity-50">
              {exporting ? "Preparing..." : "Export to Sage Pastel Payroll (CSV) — Review Only"}
            </button>
          </div>
        </div>
        {!loading && !exportState.enabled && <p role="note" data-evidence="pastel-export-reason" className="text-sm text-gray-600">{exportState.reason}</p>}
      </section>

      {user.role === "Finance" && <>
        <PayslipImportPreview />
        <PayslipDeliveryReconciliation />
      </>}
      {error && <ErrorBanner message={error} />}
      {exportError && <ErrorBanner message={exportError} />}

      {loading ? (
        <div className="flex min-h-40 items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-500">Loading payroll summary...</div>
      ) : report && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="Technicians" value={employees.length} tone="blue" />
            <StatCard label="Normal hours" value={formatHours(totals?.normal_hours)} />
            <StatCard label="Overtime 1.5 / 2.0" value={`${formatHours(totals?.overtime_15_hours)} / ${formatHours(totals?.overtime_20_hours)}`} tone="amber" />
            <StatCard label="Total hours" value={formatHours(totals?.total_hours)} tone="green" />
          </div>

          {blocked.length > 0 && (
            <div role="alert" data-evidence="payroll-blockers" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <p className="font-semibold">These employees must be fixed before the Pastel export is allowed:</p>
              <ul className="mt-1 list-disc pl-5">
                {blocked.map((e) => <li key={e.technician_id || e.full_name}>{e.full_name}: {payrollBlockerText(e)}</li>)}
              </ul>
            </div>
          )}

          {(report.warnings || []).length > 0 && (
            <div role="note" data-evidence="payroll-warnings" className="rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-700">
              <p className="font-semibold">Check these before you download:</p>
              {report.warnings.map((w, i) => <p key={i} className="mt-1">{w.message}</p>)}
              {canExportPayroll(user.role) && blocked.length === 0 && report.review_token && (
                <label className="mt-2 flex min-h-11 items-center gap-3 font-medium">
                  <Input type="checkbox" className="!w-5 !min-h-0 h-5 shrink-0" data-evidence="payroll-notes-confirm" checked={notesConfirmed}
                    onChange={(e) => setConfirmedToken(e.target.checked ? report.review_token : "")} />
                  <span>I have read these notes and checked the hours.</span>
                </label>
              )}
            </div>
          )}

          {/* The payroll report carries hours only. Do not show a payout here until Finance's
              approved pay rates reach this screen from the server. */}
          <Notice variant="info" title="Contractor Statements are not available" data-evidence="contractor-statement-unavailable">
            ORAC does not have Finance's approved pay rates for this report, so it cannot show how much a worker is owed. Use the approved hours below. Pay amounts are on each worker's payslip.
          </Notice>

          <DataTable
            title={`Hours by technician - ${month}`}
            columns={["Full name", "National ID", "Trade", "Normal hours", "Overtime 1.5 hours", "Overtime 2.0 hours", "Total hours", "Days worked"]}
            rows={employees}
            emptyStateClassName="px-5 py-6 flex flex-col items-center justify-center text-center"
            emptyText="No approved Worksheet hours were found for this month."
            renderRow={(row) => (
              <tr key={row.technician_id || row.full_name} className="hover:bg-gray-50">
                <td className="px-5 py-3.5 font-medium">{row.full_name}</td>
                <td className="px-5 py-3.5">{row.national_id || <span className="text-amber-800">Missing</span>}</td>
                <td className="px-5 py-3.5">{row.trade || "-"}</td>
                <td className="px-5 py-3.5 tabular-nums">{formatHours(row.normal_hours)}</td>
                <td className="px-5 py-3.5 tabular-nums">{formatHours(row.overtime_15_hours)}</td>
                <td className="px-5 py-3.5 tabular-nums">{formatHours(row.overtime_20_hours)}</td>
                <td className="px-5 py-3.5 font-semibold tabular-nums">{formatHours(row.total_hours)}</td>
                <td className="px-5 py-3.5 tabular-nums">{row.days_worked}</td>
              </tr>
            )}
          />
        </>
      )}
    </div>
  );
}
