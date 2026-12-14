import React, { useEffect, useState } from "react";
import { collections, documents } from "../api/client.js";
import OwnPayslipsPanel from "../components/OwnPayslipsPanel.jsx";
import PageHeaderBanner from "../components/PageHeaderBanner.jsx";
import Button from "../components/ui/Button.jsx";
import Field from "../components/ui/Field.jsx";
import Input from "../components/ui/Input.jsx";
import Select from "../components/ui/Select.jsx";
import { ErrorBanner } from "../components/PageStates.jsx";
import { ICONS } from "../components/icons.jsx";

const access = {
  quotes: ["Admin", "Management", "Sales", "Finance", "Operations", "Client Viewer"],
  purchase_orders: ["Admin", "Management", "Finance", "Operations"],
  dispatch_cards: ["Admin", "Management", "Operations", "Supervisor", "Technician"],
  field_worksheets: ["Admin", "Management", "Operations", "Supervisor", "Technician"],
  invoices: ["Admin", "Management", "Finance", "Client Viewer"]
};

const categories = {
  quotes: { label: "Quotations", singular: "Quotation", reference: "quote_number" },
  purchase_orders: { label: "Customer Purchase Orders", singular: "Customer Purchase Order", reference: "po_reference" },
  dispatch_cards: { label: "Job Cards", singular: "Job Card", reference: "dispatch_number" },
  field_worksheets: { label: "Timesheets", singular: "Timesheet", reference: "worksheet_number" },
  invoices: { label: "Invoices", singular: "Invoice", reference: "invoice_number" }
};
const PAGE_SIZE = 10;

function documentStatus(value) {
  if (!value) return "Status unavailable";
  return value.replace(/[_-]+/g, " ").replace(/^\w/, (character) => character.toUpperCase());
}

const specialistCoverage = {
  "Procurement & Stores": {
    workspace: "/procurement",
    summary: "Controlled PDFs for Purchase Requisitions, Supplier POs, Goods Received Notes, and Store Issue Vouchers are available directly inside Procurement & Inventory."
  },
  "Fleet & Facilities": {
    workspace: "/fleet",
    summary: "Controlled PDFs for Vehicle Trip Sheets, Maintenance Job Cards, and the Fleet Statutory Compliance Report are available here and inside Fleet Management."
  },
  "HSE & Quality": {
    workspace: "/hse",
    summary: "Controlled PDFs for Pre-Dispatch PPE Checklists, Toolbox Talks, JSAs, Quality Inspections, and HSE Incident Reports are available inside HSE & Quality."
  },
  "Human Resources": {
    workspace: "/artisans",
    summary: "Controlled PDFs for Artisan Compliance & Induction Dossiers and Leave Request Authorization Records are available inside the Artisan & HR workspace. Protected payslip delivery remains behind HR/Finance sign-off."
  }
};

export default function DocumentsPage({ user }) {
  return <DocumentsWorkspace key={JSON.stringify([user.id, user.role, user.client_id])} user={user} />;
}

function DocumentsWorkspace({ user }) {
  const available = Object.keys(access).filter((name) => access[name].includes(user.role));
  const [records, setRecords] = useState({});
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState("");
  const specialistInfo = specialistCoverage[user.role] || null;

  useEffect(() => {
    let active = true;
    Promise.all(available.map(async (name) => {
      const list = await collections.list(name);
      if (!Array.isArray(list)) throw new Error("The document list could not be loaded.");
      const filtered = user.role === "Client Viewer" && name === "quotes"
        ? (list || []).filter((q) => q.status !== "Draft")
        : list;
      return [name, filtered];
    }))
      .then((items) => { if (active) setRecords(Object.fromEntries(items)); })
      .catch((err) => { if (active) setError(err.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [user.role]);

  async function download(type, id) {
    setDownloading(`${type}:${id}`); setError("");
    try { await documents.download(type, id); } catch (err) { setError(err.message); } finally { setDownloading(""); }
  }

  return <div data-evidence="documents-ready" className="space-y-6">
    <PageHeaderBanner eyebrow="Controlled records" title="Documents" subtitle="Download authorised PDF records across the quote-to-invoice workflow." iconPath={ICONS.document} />
    {(user.role === "Technician" || user.can_view_own_payslips === true) && <OwnPayslipsPanel key={user.id} />}
    {error && <ErrorBanner message={error} />}
    {["Admin", "Finance"].includes(user.role) && (
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          variant="secondary"
          size="sm"
          loading={downloading === "finance_schedule"}
          onClick={async () => {
            setDownloading("finance_schedule");
            setError("");
            try { await documents.financeSchedulePdf(); } catch (err) { setError(err.message); } finally { setDownloading(""); }
          }}
        >
          Open Orders Schedule PDF
        </Button>
      </div>
    )}
    {user.role === "Client Viewer" && user.client_id && (
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          variant="secondary"
          size="sm"
          loading={downloading === `client_statements:${user.client_id}`}
          onClick={() => download("client_statements", user.client_id)}
        >
          Account Statement PDF
        </Button>
      </div>
    )}
    {loading ? <div data-evidence="documents-loading" role="status" className="py-12 text-center text-ux-secondary text-orac-text-secondary">Loading authorised documents…</div> : available.length > 0 ? (
      Object.keys(records).length > 0 && <DocumentRegister available={available} records={records} user={user} downloading={downloading} onDownload={download} />
    ) : (
      <section data-evidence="specialist-documents-scope" className="border-y border-orac-border bg-orac-surface px-5 py-6 space-y-3">
        <h2 className="text-base font-semibold text-orac-slate">{user.role} Document Coverage</h2>
        <p className="text-orac-text-muted">{specialistInfo ? specialistInfo.summary : "No commercial PDF categories are assigned to this role yet."}</p>
        {specialistInfo && <p className="text-orac-text-muted">Primary operational workspace: <span className="font-semibold text-orac-slate">{specialistInfo.workspace}</span></p>}
        {["Admin", "Management", "Operations", "Fleet & Facilities"].includes(user.role) && (
          <div>
            <Button
              variant="secondary"
              size="sm"
              loading={downloading === "fleet_compliance_report"}
              onClick={async () => {
                setDownloading("fleet_compliance_report");
                setError("");
                try { await documents.fleetCompliancePdf(); } catch (err) { setError(err.message); } finally { setDownloading(""); }
              }}
            >
              Fleet Compliance Report PDF
            </Button>
          </div>
        )}
      </section>
    )}
  </div>;
}

function DocumentRegister({ available, records, user, downloading, onDownload }) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const rows = available.flatMap((type) => (records[type] || []).map((row) => ({
    type,
    row,
    reference: row[categories[type].reference] || row.id
  })));
  const categoryRows = category ? rows.filter((item) => item.type === category) : rows;
  const statuses = [...new Set(categoryRows.map(({ row }) => row.status).filter(Boolean))].sort();
  const term = query.trim().toLowerCase();
  const results = categoryRows.filter(({ row, reference }) =>
    (!status || row.status === status) &&
    (String(reference).toLowerCase().includes(term) || String(row.id).toLowerCase().includes(term))
  );
  const pageCount = Math.max(1, Math.ceil(results.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const start = (currentPage - 1) * PAGE_SIZE;
  const visibleRows = results.slice(start, start + PAGE_SIZE);
  const hasFilters = Boolean(query || category || status);

  return (
    <section aria-label="Document register" className="min-w-0 space-y-3 rounded-xl border border-orac-border-default bg-orac-surface p-3 sm:p-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-[minmax(0,2fr)_repeat(2,minmax(0,1fr))]">
        <Field id="document-search" label="Search by document reference" className="col-span-2 min-w-0 md:col-span-1">
          <Input id="document-search" type="search" value={query} onChange={(event) => {
            setQuery(event.target.value);
            setPage(1);
          }} />
        </Field>
        <Field id="document-type" label="Document type" className="min-w-0">
          <Select id="document-type" value={category} onChange={(event) => {
            setCategory(event.target.value);
            setStatus("");
            setPage(1);
          }}>
            <option value="">All types</option>
            {available.map((type) => <option key={type} value={type}>{categories[type].label}</option>)}
          </Select>
        </Field>
        <Field id="document-status" label="Status" className="min-w-0">
          <Select id="document-status" value={status} onChange={(event) => {
            setStatus(event.target.value);
            setPage(1);
          }}>
            <option value="">All statuses</option>
            {statuses.map((value) => <option key={value} value={value}>{documentStatus(value)}</option>)}
          </Select>
        </Field>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="text-ux-secondary text-orac-text-secondary">
          {results.length ? `Showing ${start + 1}–${start + visibleRows.length} of ${results.length} documents` : "No documents to show"}
        </p>
        {hasFilters && <Button variant="link" onClick={() => {
          setQuery("");
          setCategory("");
          setStatus("");
          setPage(1);
        }}>Clear filters</Button>}
      </div>
      {visibleRows.length ? (
        <ul className="divide-y divide-orac-border-default border-y border-orac-border-default">
          {visibleRows.map(({ type, row, reference }) => (
            <DocumentRow key={`${type}:${row.id}`} type={type} row={row} reference={reference} user={user} downloading={downloading} onDownload={onDownload} />
          ))}
        </ul>
      ) : <p className="py-6 text-ux-secondary text-orac-text-secondary">
        {hasFilters ? "No documents match these filters." : "No authorised documents are available."}
      </p>}
      {pageCount > 1 && (
        <nav aria-label="Document pages" className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="secondary" size="sm" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>Previous</Button>
          <span className="text-ux-secondary">Page {currentPage} of {pageCount}</span>
          <Button variant="secondary" size="sm" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}>Next</Button>
        </nav>
      )}
    </section>
  );
}

function DocumentRow({ type, row, reference, user, downloading, onDownload }) {
  const canViewOrderAck = ["Admin", "Management", "Sales", "Finance", "Operations", "Client Viewer"].includes(user.role);
  const canViewDeliveryNote = ["Admin", "Management", "Operations", "Finance", "Client Viewer"].includes(user.role);
  const isFinanceOrAdminOrMgmt = ["Admin", "Management", "Finance"].includes(user.role);
  const canViewStatement = isFinanceOrAdminOrMgmt || user.role === "Client Viewer";
  const statementClient = row.client_id || (user.role === "Client Viewer" ? user.client_id : null);
  const moreActions = [];
  if (type === "invoices" && canViewStatement && statementClient) {
    moreActions.push(["client_statements", statementClient, "Customer Statement PDF"]);
  }
  if (type === "quotes" && canViewOrderAck) moreActions.push(["order_acknowledgments", row.id, "Order Acknowledgement PDF"]);
  if (type === "quotes" && isFinanceOrAdminOrMgmt) {
    moreActions.push(["invoice_readiness_pack", row.id, "Readiness Pack PDF"], ["invoice_previews", row.id, "Invoice Preview PDF"]);
  }
  if ((type === "quotes" || type === "dispatch_cards") && canViewDeliveryNote) {
    moreActions.push(["delivery_notes", row.id, "Delivery Note PDF"]);
  }

  return (
    <li className="min-w-0 py-2">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 break-words">
          <p className="font-semibold text-orac-text-primary">{reference}</p>
          <p className="text-ux-secondary text-orac-text-secondary">{categories[type].singular} · {documentStatus(row.status)}</p>
        </div>
        <Button variant="secondary" size="sm" className="min-h-11" aria-label={`Download PDF for ${reference}`} loading={downloading === `${type}:${row.id}`} onClick={() => onDownload(type, row.id)}>Download PDF</Button>
      </div>
      {moreActions.length > 0 && (
        <details className="mt-1">
          <summary aria-label={`More documents for ${reference}`} className="min-h-11 w-fit cursor-pointer rounded px-1 py-2 text-ux-secondary font-semibold text-orac-accent focus-visible:ring-2 focus-visible:ring-orac-focus-ring">More documents</summary>
          <div className="flex flex-wrap gap-2 pb-2">
            {moreActions.map(([downloadType, id, label]) => (
              <Button key={downloadType} variant="secondary" size="sm" loading={downloading === `${downloadType}:${id}`} onClick={() => onDownload(downloadType, id)}>{label}</Button>
            ))}
          </div>
        </details>
      )}
    </li>
  );
}
