import React, { useEffect, useState } from "react";
import { collections, reports } from "../api/client.js";
import DataTable from "../components/DataTable.jsx";
import { ErrorBanner, PageEmptyState, PageLoadingSkeleton } from "../components/PageStates.jsx";
import { ICONS } from "../components/icons.jsx";
import RecordLink from "../components/RecordLink.jsx";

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
    load: () => reports.get("invoice-ready"),
    emptyText: "No dispatches are ready for invoice review.",
    emptyTitle: "Nothing ready for invoicing yet",
    emptySubtitle: "Dispatches appear here once their work is ready for invoice review."
  }
};

export default function DispatchIndexPage({ user, path }) {
  const { title, record, load, emptyText, emptyTitle, emptySubtitle } = indexes[path];
  const [result, setResult] = useState(null);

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

  return (
    <div className="space-y-4">
      <h1 className="text-ux-section font-semibold text-orac-text-primary">{title}</h1>
      {result.error ? (
        <ErrorBanner message={result.error.message || "The list could not be loaded."} />
      ) : result.rows.length === 0 ? (
        <div className="rounded-lg border border-orac-border-default bg-orac-surface shadow-sm">
          <PageEmptyState iconPath={ICONS.clipboard} title={emptyTitle} subtitle={emptySubtitle} />
        </div>
      ) : (
        <DataTable
          columns={["Dispatch"]}
          rows={result.rows}
          emptyText={emptyText}
          renderRow={(row) => (
            <tr key={row.id}>
              <td className="px-5 py-3">{row.dispatch_number || row.id}</td>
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
