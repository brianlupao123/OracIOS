import React, { useEffect, useState } from "react";
import { collections, invoicePacks } from "../api/client.js";
import DataTable from "../components/DataTable.jsx";
import { ErrorBanner, PageEmptyState, PageLoadingSkeleton } from "../components/PageStates.jsx";
import { ICONS } from "../components/icons.jsx";
import RecordLink from "../components/RecordLink.jsx";
import StatusBadge from "../components/StatusBadge.jsx";
import Button from "../components/ui/Button.jsx";
import { poName, sortWork } from "../lib/invoicePackLogic.js";

const indexes = {
  "/job-cards": {
    title: "Job Cards",
    record: "job card",
    load: () => collections.list("dispatch_cards"),
    emptyText: "No job cards are available.",
    emptyTitle: "No job cards yet",
    emptySubtitle: "They'll appear here once a quotation is dispatched to the field."
  },
  "/invoice-readiness": {
    title: "Invoice Readiness",
    record: "invoice readiness",
    intro: "Every open Job Card, and what must happen before it is invoiced.",
    load: () => invoicePacks.list(),
    emptyText: "No Job Cards here.",
    emptyTitle: "Nothing to invoice yet",
    emptySubtitle: "A Job Card appears here once the work is dispatched.",
    columns: ["Job Card", "Client", "Status", "Next step"],
    cells: (row) => [
      <><span className="font-semibold">{row.dispatch_number}</span><span className="block text-ux-secondary text-orac-text-secondary">{poName(row.po_reference)}</span></>,
      row.client || "Not recorded", <StatusBadge status={row.stage} />, row.next
    ],
    sort: sortWork,
    finished: (row) => row.stage === "Invoiced"
  }
};

export default function DispatchIndexPage({ user, path }) {
  const { title, record, load, emptyText, emptyTitle, emptySubtitle, intro, columns = ["Dispatch"], cells = (row) => [row.dispatch_number || row.id], sort = (rows) => rows, finished } = indexes[path];
  const [result, setResult] = useState(null);
  const [showFinished, setShowFinished] = useState(false);

  useEffect(() => {
    let active = true;
    load()
      .then((rows) => { if (active) setResult({ load, user, rows }); })
      .catch((error) => { if (active) setResult({ load, user, error }); });
    return () => { active = false; };
  }, [load, user]);

  if (result?.load !== load || result.user !== user) {
    return <PageLoadingSkeleton label={`Loading ${title}`} />;
  }

  const finishedCount = finished ? (result.rows || []).filter(finished).length : 0;
  const rows = sort((result.rows || []).filter((row) => showFinished || !finished?.(row)), user?.role);

  return (
    <div className="space-y-4">
      <h1 className="text-ux-section font-semibold text-orac-text-primary">{title}</h1>
      {intro && <p className="text-ux-body text-orac-text-secondary">{intro}</p>}
      {finishedCount > 0 && <Button size="sm" aria-pressed={showFinished} onClick={() => setShowFinished(!showFinished)}>{showFinished ? "Hide invoiced" : `Show invoiced (${finishedCount})`}</Button>}
      {result.error ? (
        <ErrorBanner message={result.error.message || "The list could not be loaded."} />
      ) : result.rows.length === 0 ? (
        <div className="rounded-lg border border-orac-border-default bg-orac-surface shadow-sm">
          <PageEmptyState iconPath={ICONS.clipboard} title={emptyTitle} subtitle={emptySubtitle} />
        </div>
      ) : (
        <DataTable
          columns={columns}
          rows={rows}
          emptyText={emptyText}
          renderRow={(row) => (
            <tr key={row.id}>
              {cells(row).map((cell, index) => <td key={index} className="px-5 py-3 align-top">{cell}</td>)}
            </tr>
          )}
          renderActions={(row) => (
            <RecordLink user={user} path={path} param="id" id={row.id} what={record} name={row.dispatch_number} />
          )}
        />
      )}
    </div>
  );
}
