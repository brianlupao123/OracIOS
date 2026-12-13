import React, { useState } from "react";
import { formatAmount } from "../quoteModel.js";
import Input from "./ui/Input.jsx";
import Button from "./ui/Button.jsx";

const money = value => value == null ? "—" : formatAmount(value);

export function ImportCheck({ report }) {
  if (!report) return null;
  const rejected = report.rows.filter(row => !row.valid);
  return (
    <div className="rounded-lg border border-orac-border bg-orac-surface p-3 text-ux-body text-orac-text-primary" role="status">
      <h4 className="font-semibold">Pastel Import Check and Error Report</h4>
      <p>{report.valid_count} passed · {report.rejected_count} need attention. ORAC checked the invoices. No file was imported.</p>
      {rejected.length > 0 && <ol className="mt-2 space-y-2">
        {rejected.map(row => (
          <li key={row.row_number} className="border-l-2 border-orac-danger-border pl-3">
            <strong>Row {row.row_number} · {row.invoice_reference || "Missing reference"}</strong>
            <p>{row.issue}</p>
            <p>{row.next_action}</p>
          </li>
        ))}
      </ol>}
      <details className="mt-2">
        <summary className="cursor-pointer">Review checked invoices</summary>
        {report.rows.map(row => (
          <p key={row.row_number} className="py-1">
            {row.row_number} · {row.invoice_reference} · {row.valid
              ? report.currency + " " + money(row.inclusive_cents / 100) + " · Due " + row.due_date
              : "Needs correction"}
          </p>
        ))}
      </details>
    </div>
  );
}

export function ReconciliationReport({ report }) {
  const [query, setQuery] = useState("");
  const [exceptions, setExceptions] = useState(false);
  const [limit, setLimit] = useState(8);
  if (!report) return null;
  const rows = report.rows.filter(row =>
    (!exceptions || row.is_unmatched || row.is_duplicate_reference) &&
    [row.orac_reference, row.orac_invoice_number, row.pastel_document_number]
      .some(value => String(value || "").toLowerCase().includes(query.trim().toLowerCase()))
  );
  return (
    <details className="rounded-lg border border-orac-border p-3 text-ux-body text-orac-text-primary">
      <summary className="cursor-pointer font-semibold">Pastel Reconciliation Report · {report.reconciled_count} matched · {report.unmatched_count} to review</summary>
      <p className="my-2 text-ux-caption text-orac-text-secondary">
        The difference is the recorded Sage total less the ORAC total. A dash means there is no individual amount to compare.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Input aria-label="Find invoice, batch or Sage number" placeholder="Find invoice, batch or Sage number"
          value={query} onChange={event => { setQuery(event.target.value); setLimit(8); }} />
        <Button size="sm" variant={exceptions ? "primary" : "outline"} aria-pressed={exceptions}
          onClick={() => { setExceptions(!exceptions); setLimit(8); }}>Needs review</Button>
      </div>
      {!rows.length && <p className="mt-2">No entries match this view.</p>}
      <ul className="divide-y divide-orac-border">
        {rows.slice(0, limit).map((row, i) => (
          <li key={row.batch_id + "-" + i} className="flex flex-wrap items-center justify-between gap-2 py-3">
            <div>
              <strong>{row.orac_invoice_number}</strong> · Sage {row.pastel_document_number || "unassigned"}
              <p className="text-ux-caption">{row.orac_reference} · {row.reconciliation_status === "failed" ? "Import failed"
                : row.is_duplicate_reference ? "Check duplicate" : row.is_unmatched ? "Review required" : "Matched"}</p>
              {row.rehearsal_currency && <p>Test currency only</p>}
            </div>
            <div>
              <p>{row.currency || "Currency unknown"} · ORAC {money(row.total)} · Sage {money(row.confirmed_total)}</p>
              <p className="text-ux-caption">Excl {money(row.subtotal)} · Tax {money(row.tax)} · Difference {money(row.variance)}</p>
            </div>
          </li>
        ))}
      </ul>
      {rows.length > limit && <Button variant="outline" size="sm" onClick={() => setLimit(limit + 8)}>Show more ({rows.length - limit})</Button>}
    </details>
  );
}
