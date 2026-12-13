import React, { useEffect, useState } from "react";
import { retentionPreview } from "../api/compliance.js";
import Badge from "./ui/Badge.jsx";
import Button from "./ui/Button.jsx";
import Notice from "./ui/Notice.jsx";
import Panel from "./ui/Panel.jsx";

const events = {
  document_issue_date: "Document issued",
  incident_closure_date: "Incident closed",
  employment_end_date: "Employment ended",
  service_event_date: "Service performed"
};

export function RetentionReport({ report }) {
  const { decision_table: rules, results } = report;
  const held = results.filter((row) => row.result === "ON_HOLD").length;
  const unclassified = results.filter((row) => row.result === "UNKNOWN_CLASS").length;

  return (
    <div className="space-y-4">
      <dl className="grid gap-3 md:grid-cols-2">
        {rules.map((rule) => (
          <div key={rule.record_class} className="rounded-lg border border-orac-border-default p-4">
            <dt className="font-semibold">{rule.label}</dt>
            <dd className="mt-2 text-orac-text-secondary">Owner · {rule.owner}</dd>
            <dd className="text-orac-text-secondary">Proposed start · {events[rule.retention_start_event]}</dd>
            <dd className="mt-3 flex flex-wrap items-center gap-2">
              <Badge tone="warning">Period pending</Badge>
              {rule.proposed_retention_years != null && (
                <span className="text-ux-secondary">{rule.proposed_retention_years} years proposed only</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
      <details className="rounded-lg border border-orac-border-default p-4">
        <summary className="cursor-pointer font-semibold">
          Fictional examples ({results.length}) · {held} on hold · {unclassified} unclassified
        </summary>
        <p className="my-3 text-orac-text-secondary">A legal or operational hold takes priority regardless of age.</p>
        <ul className="divide-y divide-orac-border-default">
          {results.map((row) => {
            const rule = rules.find((item) => item.record_class === row.record_class);
            const date = rule && row[rule.retention_start_event];
            const onHold = row.result === "ON_HOLD";
            return (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div>
                  <div className="font-semibold">{row.id}</div>
                  <div className="text-ux-secondary text-orac-text-secondary">
                    {rule ? `${rule.label} · ${events[rule.retention_start_event]} ${date || "date unknown"}` : "Record class unknown"}
                  </div>
                  {onHold && <p>{row.hold_reason || "Reason unavailable"}</p>}
                </div>
                <Badge tone={onHold ? "warning" : "neutral"}>
                  {onHold ? "On hold" : rule ? "Awaiting owner decision" : "Needs classification"}
                </Badge>
              </li>
            );
          })}
        </ul>
      </details>
    </div>
  );
}

export default function RetentionPreviewPanel() {
  const [report, setReport] = useState(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    retentionPreview().then((data) => {
      if (data.automatic_deletion_enabled !== false || !Array.isArray(data.results)
          || !Array.isArray(data.decision_table) || data.decision_table.some((row) => row.owner_approved !== false)) {
        throw new Error("The response does not match the pending retention preview.");
      }
      if (current) setReport(data);
    }).catch((err) => { if (current) setError(err.message); });
    return () => { current = false; };
  }, [attempt]);

  return (
    <Panel className="space-y-4 text-ux-body text-orac-text-primary">
      <div>
        <h2 className="font-semibold">Record retention preview</h2>
        <p className="mt-1 text-orac-text-secondary">
          This report uses fictional records only. All periods await owner approval. Automatic deletion is disabled.
        </p>
      </div>
      {error ? (
        <Notice variant="error">
          {error} <Button variant="link" onClick={() => { setError(""); setAttempt(attempt + 1); }}>Try again</Button>
        </Notice>
      ) : report ? <RetentionReport report={report} /> : <p role="status">Loading fictional examples…</p>}
    </Panel>
  );
}
