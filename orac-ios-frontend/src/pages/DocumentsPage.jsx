import React, { useEffect, useState } from "react";
import { collections, documents } from "../api/client.js";
import DataTable from "../components/DataTable.jsx";
import OwnPayslipsPanel from "../components/OwnPayslipsPanel.jsx";
import PageHeaderBanner from "../components/PageHeaderBanner.jsx";
import Button from "../components/ui/Button.jsx";
import { ErrorBanner } from "../components/PageStates.jsx";
import { ICONS } from "../components/icons.jsx";

const access = {
  quotes: ["Admin", "Management", "Sales", "Finance", "Operations", "Client Viewer"],
  purchase_orders: ["Admin", "Management", "Finance", "Operations"],
  dispatch_cards: ["Admin", "Management", "Operations", "Supervisor", "Technician"],
  field_worksheets: ["Admin", "Management", "Operations", "Supervisor", "Technician"],
  invoices: ["Admin", "Management", "Finance", "Client Viewer"]
};

const labels = { quotes: "Quotes", purchase_orders: "Purchase Orders", dispatch_cards: "Job Cards", field_worksheets: "Timesheets", invoices: "Invoices" };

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
    {user.role === "Technician" && <OwnPayslipsPanel key={user.id} />}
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
    {loading ? <div data-evidence="documents-loading" className="py-16 text-center text-sm text-slate-500">Loading authorised documents...</div> : available.length > 0 ? available.map((type) => <DocumentTable key={type} type={type} userRole={user.role} userClientId={user.client_id} rows={records[type] || []} downloading={downloading} onDownload={download} />) : (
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

function DocumentTable({ type, userRole, userClientId, rows, downloading, onDownload }) {
  const titleField = type === "quotes" ? "quote_number" : type === "purchase_orders" ? "po_reference" : type === "dispatch_cards" ? "dispatch_number" : type === "invoices" ? "invoice_number" : "id";
  const isFinanceOrAdminOrMgmt = ["Admin", "Management", "Finance"].includes(userRole);
  const canViewOrderAck = ["Admin", "Management", "Sales", "Finance", "Operations", "Client Viewer"].includes(userRole);
  const canViewDeliveryNote = ["Admin", "Management", "Operations", "Finance", "Client Viewer"].includes(userRole);
  const canViewStatement = ["Admin", "Management", "Finance", "Client Viewer"].includes(userRole);

  return <section className="min-w-0 border-y border-slate-200 bg-white px-5 py-5"><DataTable title={labels[type]} columns={["Record", "Status", "Document"]} rows={rows} emptyText={`No authorised ${labels[type].toLowerCase()} found.`} renderRow={(row) => <tr key={row.id} className="hover:bg-slate-50"><td className="px-5 py-3 text-sm font-medium text-orac-slate">{row[titleField] || row.id}</td><td className="px-5 py-3 text-sm text-slate-600">{row.status || "-"}</td><td className="px-5 py-3"><div className="flex flex-wrap gap-2"><button type="button" disabled={downloading === `${type}:${row.id}`} onClick={() => onDownload(type, row.id)} className="min-h-11 rounded-md border border-orac-blue px-3 py-2 text-sm font-semibold text-orac-blue hover:bg-sky-50 disabled:opacity-50">{downloading === `${type}:${row.id}` ? "Preparing..." : "Download PDF"}</button>{type === "invoices" && canViewStatement && (row.client_id || (userRole === "Client Viewer" && userClientId)) && <Button variant="secondary" size="sm" loading={downloading === `client_statements:${row.client_id || userClientId}`} onClick={() => onDownload("client_statements", row.client_id || userClientId)}>Statement PDF</Button>}{type === "quotes" && canViewOrderAck && <Button variant="secondary" size="sm" loading={downloading === `order_acknowledgments:${row.id}`} onClick={() => onDownload("order_acknowledgments", row.id)}>Order Ack</Button>}{type === "quotes" && isFinanceOrAdminOrMgmt && <><Button variant="secondary" size="sm" loading={downloading === `invoice_readiness_pack:${row.id}`} onClick={() => onDownload("invoice_readiness_pack", row.id)}>Readiness Pack</Button><Button variant="secondary" size="sm" loading={downloading === `invoice_previews:${row.id}`} onClick={() => onDownload("invoice_previews", row.id)}>Invoice Preview</Button></>}{(type === "quotes" || type === "dispatch_cards") && canViewDeliveryNote && <Button variant="secondary" size="sm" loading={downloading === `delivery_notes:${row.id}`} onClick={() => onDownload("delivery_notes", row.id)}>Delivery Note</Button>}</div></td></tr>} /></section>;
}
