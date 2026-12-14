import React, { useEffect, useState } from "react";
import { reports } from "../api/client.js";
import Button from "./ui/Button.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";
import Notice from "./ui/Notice.jsx";
import PayslipBatchReview from "./PayslipBatchReview.jsx";

const batchStatusLabels = { pending_review: "Pending review", approved: "Approved", superseded: "Superseded" };

const issueMessages = {
  INVALID_FIELD: "Check the field format or required value.",
  PERIOD_ORDER: "The period end must be on or after the start.",
  DUPLICATE_EMPLOYEE: "An earlier row already uses this employee code.",
  AMBIGUOUS_EMPLOYEE: "More than one employee has this payroll code.",
  UNKNOWN_EMPLOYEE: "This payroll code could not be matched to an employee.",
  NET_TOTAL_MISMATCH: "Gross pay minus deductions must equal net pay.",
  CONTROL_TOTAL_MISMATCH: "The row total differs from the payroll control total."
};
const labels = {
  gross_minor: "Gross pay",
  deductions_minor: "Deductions",
  net_minor: "Net pay"
};
const sampleAmounts = { gross_minor: 52500, deductions_minor: 5000, net_minor: 47500 };
const template = {
  period_start: "2026-11-01",
  period_end: "2026-11-30",
  currency: "USD",
  source_reference: "FICTIONAL-BATCH",
  source_revision: 1,
  control_totals: sampleAmounts,
  rows: [{ employee_code: "EXAMPLE-001", ...sampleAmounts }]
};

function downloadTemplate() {
  const file = new Blob([JSON.stringify(template, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = "orac-payslip-preview-example.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function issueLocation(issue) {
  if (issue.row) return "Row " + issue.row + ". ";
  const field = issue.field || "";
  const rowField = /^rows\.(\d+)(?:\.(.*))?$/.exec(field);
  if (rowField) return "Row " + (Number(rowField[1]) + 1) + (rowField[2] ? " · " + rowField[2] : "") + ". ";
  return field ? field + ". " : "";
}

export default function PayslipImportPreview() {
  const [file, setFile] = useState(null);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [issues, setIssues] = useState([]);
  const [saved, setSaved] = useState(null);
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState([]);
  const [historyError, setHistoryError] = useState("");
  const [reviewId, setReviewId] = useState(null);
  const [historyVersion, setHistoryVersion] = useState(0);
  const savedId = saved?.id;

  useEffect(() => {
    let current = true;
    setHistoryError("");
    reports.listPayslipImports()
      .then((records) => { if (current) setHistory(records); })
      .catch((err) => { if (current) setHistoryError(err.message); });
    return () => { current = false; };
  }, [savedId, historyVersion]);

  async function preview(event) {
    event.preventDefault();
    if (!file || pending || saving) return;
    setResult(null);
    setSaved(null);
    setError("");
    setIssues([]);
    if (file.size > 1_000_000) {
      setError("Choose a JSON file under 1 MB.");
      return;
    }

    setPending(true);
    try {
      let batch;
      try {
        batch = JSON.parse(await file.text());
      } catch {
        setError("This file could not be read as JSON. Download the example to check the layout.");
        return;
      }
      setResult(await reports.previewPayslipImport(batch));
    } catch (err) {
      setError(err.message);
      setIssues(err.issues || []);
    } finally {
      setPending(false);
    }
  }

  async function save() {
    if (!file || !result || pending || saving || saved) return;
    setError("");
    setIssues([]);
    setSaving(true);
    try {
      const batch = JSON.parse(await file.text());
      setSaved(await reports.savePayslipImport(batch, result.preview_hash));
    } catch (err) {
      setError(err.message);
      setIssues(err.issues || []);
      if (err.status === 409 || err.status === 422) setResult(null);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="payslip-preview-title" className="space-y-3 rounded-lg border border-orac-border-default p-4">
      <div>
        <h2 id="payslip-preview-title" className="text-ux-label font-semibold">Preview approved payroll results</h2>
        <p id="payslip-preview-help" className="mt-1 text-ux-secondary text-orac-text-muted">
          Check payroll employee codes, pay amounts and control totals before saving a batch for review.
        </p>
      </div>
      <form onSubmit={preview} className="flex flex-wrap items-end gap-3">
        <Field id="payslip-import-file" label="Payroll result file (JSON)" className="min-w-0">
          <Input
            id="payslip-import-file"
            type="file"
            accept=".json,application/json"
            aria-describedby="payslip-preview-help"
            disabled={pending || saving}
            onChange={(event) => {
              setFile(event.target.files?.[0] || null);
              setResult(null);
              setSaved(null);
              setIssues([]);
              setError("");
            }}
          />
        </Field>
        <Button type="submit" disabled={!file || pending || saving}>{pending ? "Checking…" : "Preview batch"}</Button>
        <Button type="button" variant="secondary" onClick={downloadTemplate}>Download fictional example</Button>
      </form>
      {error && (
        <Notice variant="error">
          <p>{error}</p>
          {issues.length > 0 && (
            <ul className="mt-2 max-h-60 list-disc overflow-auto pl-5">
              {issues.map((issue, index) => (
                <li key={index}>{issueLocation(issue)}{issueMessages[issue.code] || "Check this entry."}</li>
              ))}
            </ul>
          )}
        </Notice>
      )}
      {result && (
        <div role="status" className="space-y-2 text-ux-body">
          <p className="font-semibold">Payroll checks passed</p>
          <p>{result.row_count} {result.row_count === 1 ? "Technician" : "Technicians"} · {result.period_start} to {result.period_end}</p>
          <dl className="grid gap-2 sm:grid-cols-3">
            {Object.entries(labels).map(([key, label]) => (
              <div key={key}>
                <dt>{label}</dt>
                <dd className="font-semibold">{result.totals[key].toLocaleString()} {result.currency} minor units</dd>
              </div>
            ))}
          </dl>
          {!saved && (
            <Button type="button" onClick={save} loading={saving}>
              {saving ? "Saving…" : "Save for review"}
            </Button>
          )}
          {saved && <Notice variant="success">Batch saved for review. No payslip has been issued.</Notice>}
        </div>
      )}
      <div className="space-y-2 text-ux-body">
        <h3 className="text-ux-label">Recent payroll batches</h3>
        {historyError && <Notice variant="error">{historyError}</Notice>}
        {history.length > 0 && (
          <ul className="space-y-2">
            {history.map((item) => (
              <li key={item.id} className="rounded-lg border border-orac-border-default p-2">
                <strong className="break-words">{item.source_reference}</strong>
                <span> · Revision {item.source_revision} · {batchStatusLabels[item.status]}</span>
                <p className="text-ux-secondary text-orac-text-muted">
                  {item.period_start} to {item.period_end} · {item.currency} · {item.row_count} {item.row_count === 1 ? "Technician" : "Technicians"}
                </p>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setReviewId(item.id)}
                  aria-label={"Review payroll revision " + item.source_revision + " for " + item.source_reference}
                >
                  Review batch
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {reviewId && (
        <PayslipBatchReview
          key={reviewId}
          batchId={reviewId}
          onClose={() => setReviewId(null)}
          onApproved={() => setHistoryVersion((version) => version + 1)}
        />
      )}
    </section>
  );
}
