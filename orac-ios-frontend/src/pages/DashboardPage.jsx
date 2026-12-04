import React, { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { artisans, attendance, fleet, hse, procurement, summary, collections, quotes as quotesApi } from "../api/client.js";
import StatusBadge from "../components/StatusBadge.jsx";
import DataTable from "../components/DataTable.jsx";
import PageTitle from "../components/ui/PageTitle.jsx";
import AIAssistantPanel from "../components/AIAssistantPanel.jsx";
import SectionTitle from "../components/ui/SectionTitle.jsx";
import Button from "../components/ui/Button.jsx";
import QuickActionsBar from "../components/QuickActionsBar.jsx";
import { canAccessRoute } from "../accessPolicy.js";
import { formatMoney } from "../lib/format.js";
import { ROLE_DASHBOARDS, getDashboardActions } from "../features/dashboard/roleDashboardModel.js";
import { useDashboardRead } from "../features/dashboard/useDashboardRead.js";
import { loadSpecialistDashboardMetrics } from "../lib/specialistDashboardMetrics.js";

/**
 * Role-aware operational dashboard.
 * Adapted from feedback-ecosystem RoleDashboard.jsx + DashboardComp.jsx patterns.
 * Shows KPI stat cards + recent activity tables tailored to the user's role.
 */

const ROLE_GREETING = {
  Admin:                   "Admin Console",
  Management:              "Management Overview",
  Sales:                   "Sales Pipeline",
  Operations:              "Operations Center",
  Technician:              "My Assignments",
  Supervisor:              "Supervisor Review",
  Finance:                 "Finance & Invoicing",
  "Client Viewer":         "Client Dashboard",
  "Procurement & Stores":  "Procurement & Stores Hub",
  "Fleet & Facilities":    "Fleet Logistics & Compliance Hub",
  "HSE & Quality":         "HSE Safety & Quality Hub",
  "Human Resources":       "Human Resources & Workforce"
};

const ROLE_FIRST_STEPS = {
  Admin: ["Review pending access requests.", "Confirm roles and client assignments before granting access.", "Review pilot issues with their owners."],
  Management: ["Review open operational priorities.", "Check overdue work and outstanding approvals.", "Escalate exceptions to the responsible team."],
  Sales: ["Review incoming enquiries.", "Prepare a quote against the agreed scope.", "Track the client PO and its verification status."],
  Operations: ["Check that the job is ready for dispatch.", "Assign the site, workers and schedule.", "Follow up on field records and outstanding sign-offs."],
  Technician: ["Open your assigned job and confirm the site.", "Record actual work and hours against that job.", "Check for returned timesheets and correct them."],
  Supervisor: ["Open the team's submitted timesheets.", "Compare recorded hours and evidence with the job.", "Approve or return each record with a reason."],
  Finance: ["Check the received PO against the quote.", "Review approved work and invoice readiness.", "Reconcile draft billing and the review export."],
  "Client Viewer": ["Find the quote for your organisation.", "Check the scope and submit PO evidence where requested.", "Review the status of your documents."],
  "Procurement & Stores": ["Review requests awaiting action.", "Record received stock against the supplier order.", "Compare invoice figures with the order and receipt."],
  "Fleet & Facilities": ["Review fleet availability.", "Check inspection or maintenance exceptions.", "Follow up on unresolved fleet issues."],
  "HSE & Quality": ["Review open safety issues.", "Log incidents under the recorded classification.", "Follow up on unresolved actions."],
  "Human Resources": ["Review workforce profiles.", "Check induction and certification status.", "Follow up on missing or expired evidence."]
};

function RoleFirstSteps({ user }) {
  const key = `orac:first-steps:${user.id}:${user.role}`;
  const steps = ROLE_FIRST_STEPS[user.role];
  const [open, setOpen] = useState(() => {
    try { return !["seen", "dismissed"].includes(localStorage.getItem(key)); } catch { return true; }
  });
  useEffect(() => {
    if (!steps) return;
    try { localStorage.setItem(key, "seen"); } catch { /* Guidance stays available on this visit. */ }
  }, [key, steps]);

  if (!steps) return null;
  return (
    <section className="rounded-lg border border-orac-border-default bg-orac-surface px-4">
      <Button variant="bare" aria-expanded={open} aria-controls="dashboard-first-steps"
        onClick={() => setOpen(!open)} className="flex min-h-11 w-full items-center justify-between gap-3 text-left font-semibold">
        Your job in ORAC <span className="text-ux-secondary font-normal">{open ? "Hide" : "Show"}</span>
      </Button>
      <ol id="dashboard-first-steps" hidden={!open} className="list-decimal space-y-1 pb-4 pl-5 text-ux-secondary text-orac-text-secondary">
        {steps.map((step) => <li key={step}>{step}</li>)}
      </ol>
    </section>
  );
}

const QUOTE_DASHBOARD_ROLES = ["Admin", "Management", "Sales", "Finance", "Operations", "Client Viewer"];
const OPERATIONAL_DASHBOARD_ROLES = ["Admin", "Management", "Operations", "Supervisor", "Technician"];
const SPECIALIST_SUMMARY_READERS = {
  "/procurement": () => procurement.getSummary(),
  "/fleet": () => fleet.getSummary(),
  "/hse": () => hse.getSummary(),
  "/artisans": () => artisans.getSummary()
};
const SPECIALIST_PATHS = {
  "Procurement & Stores": "/procurement",
  "Fleet & Facilities": "/fleet",
  "HSE & Quality": "/hse",
  "Human Resources": "/artisans"
};

const EVIDENCE_TARGETS = {
  clients: "evidence-kpi-clients",
  quotes: "evidence-kpi-quotes",
  dispatches: "evidence-kpi-dispatches",
  invoices: "evidence-kpi-invoices",
  blocked_amendments: "evidence-kpi-blocked-amendments",
  pending_supervisor_review: "evidence-kpi-worksheets-review",
  worksheets: "evidence-kpi-worksheets",
  returned_for_correction: "evidence-kpi-returned-for-correction"
};

const loadCollection = (name) => async () => {
  const rows = await collections.list(name);
  if (!Array.isArray(rows)) throw new Error("Invalid collection response");
  return rows;
};
const readQuotes = loadCollection("quotes");
const readDispatches = loadCollection("dispatch_cards");
const readWorksheets = loadCollection("field_worksheets");
const readSites = loadCollection("mine_sites");
const readEquipment = loadCollection("equipment_tags");
const readWorkers = loadCollection("users");
const readAccessRequests = loadCollection("access_requests");

function ReadStatus({ read, label }) {
  if (read.phase === "restricted") {
    return <p role="status" className="text-ux-secondary text-orac-text-secondary">You do not have access to {label}.</p>;
  }
  if (read.phase === "error") {
    return (
      <div role="status" className="flex flex-wrap items-center gap-x-3 text-ux-secondary text-orac-text-secondary">
        <span>Could not load {label}.</span>
        <Button variant="link" onClick={read.retry} className="min-h-11">Try again</Button>
      </div>
    );
  }
  return read.phase === "loading" ? <div role="status" className="text-ux-secondary text-orac-text-secondary">Loading {label}…</div> : null;
}

function TaskSection({ id, title, items, counts, prioritized = false, emptyMessage, overviewIds = [] }) {
  if (!items.length && !emptyMessage) return null;
  const ordered = prioritized
    ? [...items.filter(({ count }) => counts[count] !== 0), ...items.filter(({ count }) => counts[count] === 0)]
    : items;
  return (
    <section id={id} data-evidence-target={id} className="space-y-2">
      <SectionTitle>{title}</SectionTitle>
      {ordered.length > 0 ? (
        <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {ordered.map(({ id: itemId, label, route, count }) => {
            const value = counts[count];
            const target = prioritized && !overviewIds.includes(count) ? EVIDENCE_TARGETS[count] : undefined;
            return (
              <li key={itemId} id={target} data-evidence-target={target}>
                <Link to={route} onClick={route.startsWith("/#") ? (event) => {
                  const destination = document.getElementById(route.slice(2));
                  if (destination) {
                    event.preventDefault();
                    destination.focus();
                  }
                } : undefined} className="flex min-h-11 items-center justify-between gap-3 rounded-lg border border-orac-border-default bg-orac-surface px-3 py-2 hover:border-orac-border-strong">
                  <span className={value === 0 ? "text-orac-text-secondary" : "font-semibold text-orac-text-primary"}>
                    {Number.isSafeInteger(value) && value > 0 ? `${value} ` : ""}{label}
                  </span>
                  {value === 0 && <span className="shrink-0 text-ux-caption text-orac-text-secondary">Nothing waiting</span>}
                </Link>
              </li>
            );
          })}
        </ul>
      ) : <p className="text-orac-text-secondary">{emptyMessage}</p>}
    </section>
  );
}

export default function DashboardPage({ user }) {
  return <DashboardContent key={`${user.id}:${user.role}`} user={user} />;
}

function DashboardContent({ user }) {
  const navigate = useNavigate();
  const role = user.role;
  const canLoadOperationalData = OPERATIONAL_DASHBOARD_ROLES.includes(role);
  const canReports = canAccessRoute(user.role, "/reports");
  const specialistPath = SPECIALIST_PATHS[role];
  const readSpecialist = useMemo(() => {
    if (!specialistPath || !canAccessRoute(role, specialistPath)) return null;
    return async () => {
      const metrics = await loadSpecialistDashboardMetrics(role, (path) => canAccessRoute(role, path), SPECIALIST_SUMMARY_READERS);
      if (Object.keys(metrics).length === 0) throw new Error("Specialist summary unavailable");
      return metrics;
    };
  }, [role, specialistPath]);
  const statsRead = useDashboardRead(specialistPath ? null : summary.get);
  const specialistRead = useDashboardRead(readSpecialist);
  const quoteRead = useDashboardRead(QUOTE_DASHBOARD_ROLES.includes(role) ? readQuotes : null);
  const dispatchRead = useDashboardRead(canLoadOperationalData ? readDispatches : null);
  const worksheetRead = useDashboardRead(canLoadOperationalData ? readWorksheets : null);
  const siteRead = useDashboardRead(canLoadOperationalData ? readSites : null);
  const equipmentRead = useDashboardRead(canLoadOperationalData ? readEquipment : null);
  const workerRead = useDashboardRead(canLoadOperationalData ? readWorkers : null);
  const accessRead = useDashboardRead(role === "Admin" ? readAccessRequests : null);
  const attendanceRead = useDashboardRead(canAccessRoute(role, "/attendance") ? attendance.status : null);
  const [dispatchingId, setDispatchingId] = useState(null);
  const [dispatchNotice, setDispatchNotice] = useState("");
  const [dispatchError, setDispatchError] = useState("");

  async function handleDispatch(quoteId) {
    setDispatchingId(quoteId);
    setDispatchNotice("");
    setDispatchError("");
    try {
      await quotesApi.transition(quoteId, "Field_Dispatch");
      setDispatchNotice("Quotation dispatched to field successfully.");
      quoteRead.retry();
      dispatchRead.retry();
    } catch (err) {
      setDispatchError(err.message || "Failed to dispatch quotation to field.");
    } finally {
      setDispatchingId(null);
    }
  }

  const greeting = ROLE_GREETING[role] || "Dashboard";
  const model = ROLE_DASHBOARDS[role];
  const stats = statsRead.value;
  const quotes = quoteRead.value ?? [];
  const dispatches = dispatchRead.value ?? [];
  const worksheets = worksheetRead.value ?? [];
  const siteNames = Object.fromEntries((siteRead.value ?? []).map((site) => [site.id, site.name]));
  const equipmentSiteMap = Object.fromEntries((equipmentRead.value ?? []).map((eq) => [
    eq.id, eq.mine_site_name || eq.plant_name || siteNames[eq.mine_site_id] || eq.equipment_name
  ]));
  const technicianNames = Object.fromEntries((workerRead.value ?? []).map((worker) => [worker.id, worker.name || worker.email]));
  const counts = { ...stats, ...specialistRead.value };
  if (Array.isArray(accessRead.value)) counts.accessRequests = accessRead.value.filter((request) => request.status === "Pending").length;
  if (quoteRead.phase === "ready") counts.readyToDispatch = quotes.filter((quote) => quote.status === "PO_Verified").length;
  const capabilities = { attendance: attendanceRead.value?.enabled === true };
  const priorities = getDashboardActions(role, model?.needsYou ?? [], capabilities);
  const next = getDashboardActions(role, model?.next ?? [], capabilities);
  const overview = (model?.overview ?? []).filter(({ id }) => Number.isSafeInteger(counts[id]) && counts[id] >= 0);
  const hasQuotesTable = QUOTE_DASHBOARD_ROLES.includes(role);
  const hasDispatchesTable = canLoadOperationalData;
  const canSeeQuoteTotal = ["Admin", "Management", "Finance", "Sales", "Client Viewer"].includes(role);

  return (
    <div data-evidence="dashboard-ready" className="space-y-5 animate-in fade-in duration-300">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-orac-border-default pb-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <PageTitle>{greeting}</PageTitle>
          <span className="text-ux-secondary text-orac-text-secondary">{user.name || user.email}</span>
        </div>
        <time className="text-ux-secondary text-orac-text-secondary">
          {new Date().toLocaleDateString("en-ZA", { weekday: "short", day: "numeric", month: "short", year: "numeric" })}
        </time>
      </header>

      <TaskSection id="evidence-section-role-priorities" title="Needs you now" items={priorities}
        counts={counts} overviewIds={overview.map(({ id }) => id)} prioritized emptyMessage="There are no priority actions available in your workspace." />
      <ReadStatus read={statsRead} label="dashboard counts" />
      <ReadStatus read={specialistRead} label="workspace counts" />
      <ReadStatus read={accessRead} label="access requests" />
      <TaskSection title="Next" items={next} counts={counts} />

      {overview.length > 0 && (
        <section className="space-y-2">
          <SectionTitle>Overview</SectionTitle>
          <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {overview.map(({ id, label }) => (
              <div key={id} id={EVIDENCE_TARGETS[id]} data-evidence-target={EVIDENCE_TARGETS[id]}
                className="rounded-lg border border-orac-border-default bg-orac-surface p-3">
                <dt className="text-ux-secondary text-orac-text-secondary">{label}</dt>
                <dd className="text-xl font-semibold tabular-nums">{counts[id]}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {/* Pipeline status breakdown — slim inline strip per UX review F11 */}
      {canReports && stats?.status_counts && Object.keys(stats.status_counts).length > 0 && (
        <div className="rounded-xl border border-orac-border-default bg-orac-surface px-5 py-3 shadow-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-center gap-2 shrink-0">
            <span className="text-ux-label font-semibold text-orac-text-primary">Pipeline status:</span>
          </div>
          <div className="flex flex-wrap items-center gap-2 flex-1">
            {Object.entries(stats.status_counts).map(([status, count]) => (
              <div
                key={status}
                id={`evidence-pipeline-${String(status).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`}
                data-evidence-target={`evidence-pipeline-${String(status).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`}
                onClick={canReports ? () => navigate("/reports") : undefined}
                className={`inline-flex items-center gap-2 rounded-full border border-orac-border-default bg-orac-surface-muted px-3 py-1 text-ux-caption transition-colors ${
                  canReports ? "hover:bg-orac-surface hover:border-orac-border-strong cursor-pointer" : ""
                }`}
              >
                <StatusBadge status={status} />
                <span className="font-bold text-orac-text-primary tabular-nums">{count}</span>
              </div>
            ))}
          </div>
          {canReports && (
            <Button
              variant="link"
              onClick={() => navigate("/reports")}
              className="inline-flex min-h-[44px] items-center text-xs font-semibold text-orac-blue hover:underline shrink-0"
            >
              View report &rarr;
            </Button>
          )}
        </div>
      )}

      {(role === "Operations" || (role === "Admin" && counts.readyToDispatch > 0)) && (
        <div id="operations-dispatch-queue" tabIndex={-1} data-evidence="operations-dispatch-queue" className="rounded-xl border border-orac-info-border bg-orac-surface p-5 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <SectionTitle>Verified Quotations Ready for Field Dispatch</SectionTitle>
              <p className="mt-1 text-ux-caption text-orac-text-muted">PO verification complete. Authorized for Operations dispatch to create a Dispatch Card.</p>
            </div>
            <span className="rounded-full bg-orac-info-bg px-2.5 py-1 text-ux-caption font-semibold text-orac-info-text border border-orac-info-border">
              {quoteRead.phase === "ready" ? `${counts.readyToDispatch} ready` : ""}
            </span>
          </div>
          <ReadStatus read={quoteRead} label="verified quotations" />
          {counts.readyToDispatch === 0 && <p className="text-ux-secondary text-orac-text-secondary">Nothing waiting for dispatch.</p>}
          {dispatchNotice && <p className="text-ux-caption text-orac-success-text bg-orac-success-bg border border-orac-success-border rounded-lg p-2.5">{dispatchNotice}</p>}
          {dispatchError && <p className="text-ux-caption text-orac-danger-text bg-orac-danger-bg border border-orac-danger-border rounded-lg p-2.5">{dispatchError}</p>}
          <div className="divide-y divide-orac-border-default">
            {quotes.filter((q) => q.status === "PO_Verified").map((q) => (
              <div key={q.id} className="flex flex-col sm:flex-row sm:items-center sm:justify-between py-3 gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-ux-body text-orac-text-primary">{q.quotation_number || q.quote_number || q.id}</span>
                  <StatusBadge status={q.status} />
                </div>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={dispatchingId === q.id}
                  onClick={() => handleDispatch(q.id)}
                  className="shrink-0"
                >
                  {dispatchingId === q.id ? "Dispatching..." : "Dispatch to field"}
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Activity tables — full width when only one table exists for the role */}
      <div className={`grid gap-5 ${hasQuotesTable && hasDispatchesTable ? "lg:grid-cols-2" : "grid-cols-1"}`}>
        {/* Recent quotes */}
        {hasQuotesTable && quoteRead.phase !== "ready" && <ReadStatus read={quoteRead} label="recent quotes" />}
        {hasQuotesTable && quoteRead.phase === "ready" && (
          <DataTable
            title="Recent quotes"
            columns={canSeeQuoteTotal ? ["Number", "Status", "Total"] : ["Number", "Status"]}
            rows={quotes.slice(0, 8)}
            emptyText="No quotes yet"
            renderRow={(q) => (
              <tr key={q.id} className="transition-colors hover:bg-orac-row-hover">
                <td className="px-6 py-4 font-medium text-orac-text-primary">{q.quotation_number || q.quote_number || q.id}</td>
                <td className="px-6 py-4"><StatusBadge status={q.status} /></td>
                {canSeeQuoteTotal && <td className="px-6 py-4 tabular-nums text-right">{formatMoney(q.total_amount)}</td>}
              </tr>
            )}
          />
        )}

        {/* Recent dispatches (not for Client Viewer) */}
        {hasDispatchesTable && dispatchRead.phase !== "ready" && <ReadStatus read={dispatchRead} label="recent dispatches" />}
        {hasDispatchesTable && dispatchRead.phase === "ready" && (
          <DataTable
            title="Recent dispatches"
            columns={["ID", "Status", "Site"]}
            rows={dispatches.slice(0, 8)}
            emptyText="No dispatches yet"
            renderRow={(d) => (
              <tr key={d.id} className="transition-colors hover:bg-orac-row-hover">
                <td className="px-6 py-4 font-medium text-orac-text-primary">{d.dispatch_number || d.id}</td>
                <td className="px-6 py-4"><StatusBadge status={d.status} /></td>
                <td className="px-6 py-4 text-orac-text-muted">
                  {d.site_name || d.mine_site || siteNames[d.site_id] || equipmentSiteMap[d.equipment_tag_id] || "Site not recorded"}
                </td>
              </tr>
            )}
          />
        )}
      </div>

      <ReadStatus read={worksheetRead} label="recent timesheets" />
      {/* Timesheets (for operational roles) */}
      {user.role !== "Client Viewer" && user.role !== "Finance" && worksheets.length > 0 && (
        <div id="evidence-section-worksheets" data-evidence-target="evidence-section-worksheets">
          <DataTable
            title="Timesheets"
            columns={["Activity", "Hours", "Status", "Technician"]}
            rows={worksheets.slice(0, 6)}
            emptyText="No timesheets"
            renderRow={(ws) => (
              <tr key={ws.id} className="transition-colors hover:bg-orac-row-hover">
                <td className="px-6 py-4 font-medium text-orac-text-primary">{ws.activity || "Not recorded"}</td>
                <td className="px-6 py-4 tabular-nums text-right">{ws.hours ?? "Not recorded"}</td>
                <td className="px-6 py-4"><StatusBadge status={ws.status} /></td>
                <td className="px-6 py-4 text-orac-text-muted">{ws.worker_name || ws.technician_name || technicianNames[ws.technician_id] || "Not recorded"}</td>
              </tr>
            )}
          />
        </div>
      )}

      <RoleFirstSteps user={user} />
      <details className="rounded-lg border border-orac-border-default bg-orac-surface p-3">
        <summary className="flex min-h-11 cursor-pointer items-center font-semibold">More actions</summary>
        <QuickActionsBar user={user} />
      </details>

      {/* Fixed-position widget: placed last in the tree for natural tab order.
          Rendering here has no visual effect since it is fixed to the viewport. */}
      <AIAssistantPanel user={user} />
    </div>
  );
}
