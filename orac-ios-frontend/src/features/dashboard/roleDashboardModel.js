import { canAccessRoute } from "../../accessPolicy.js";
import { procurementEnabled } from "../../procurementFlags.js";
import { fleetHseEnabled } from "../../fleetAndHseFlags.js";

const action = (id, label, route, count, requires) => ({ id, label, route, count, requires });
const metric = (id, label) => ({ id, label });

// Roles whose entire dashboard sits behind a display-only subsystem flag (see
// procurementFlags.js / fleetAndHseFlags.js). When the flag is off, every one of
// their actions is routed through a gated path and getDashboardActions filters
// all of them out — indistinguishable from a genuinely empty queue unless callers
// check this separately.
const SUBSYSTEM_FLAG_BY_ROLE = {
  "Procurement & Stores": procurementEnabled,
  "Fleet & Facilities": fleetHseEnabled,
  "HSE & Quality": fleetHseEnabled
};

export function isSubsystemDisabledForRole(role) {
  const isEnabled = SUBSYSTEM_FLAG_BY_ROLE[role];
  return typeof isEnabled === "function" && !isEnabled();
}

export const ROLE_DASHBOARDS = {
  Admin: {
    needsYou: [
      action("access-requests", "Access requests to review", "/admin", "accessRequests"),
      action("amendments", "Blocked amendments", "/finance", "blocked_amendments"),
      action("system-issues", "Review internal requests", "/internal-requests")
    ],
    next: [
      action("onboard", "Onboard a worker or client user", "/admin"),
      action("import", "Import records", "/imports"),
      action("master-data", "Review master data", "/operational-data")
    ],
    overview: [metric("clients", "Clients"), metric("accessRequests", "Pending access requests"), metric("dispatches", "Dispatches")]
  },
  Management: {
    needsYou: [
      action("quote-decisions", "Review quotations awaiting decisions", "/quotations"),
      action("invoice-exceptions", "Review invoice readiness", "/invoice-readiness"),
      action("weekly-review", "Review operational reports", "/reports")
    ],
    next: [
      action("contracts", "Review expiring contracts", "/contracts"),
      action("escalations", "Review escalated requests", "/internal-requests"),
      action("staff-access", "Review staff access", "/admin")
    ],
    overview: [metric("quotes", "Quotations"), metric("dispatches", "Dispatches"), metric("invoices", "Invoices")]
  },
  Operations: {
    needsYou: [
      action("ready-to-dispatch", "Verified quotations ready for dispatch", "/#operations-dispatch-queue", "readyToDispatch"),
      action("returned", "Returned timesheets", "/worksheets?status=Returned_For_Correction", "returned_for_correction"),
      action("field-progress", "Review dispatch and job progress", "/job-cards")
    ],
    next: [
      action("mobilisation", "Review mobilisation requests", "/internal-requests"),
      action("daily-records", "Open daily timesheets", "/daily-timesheets"),
      action("history", "Look up legacy records", "/legacy-history")
    ],
    overview: [metric("dispatches", "Dispatches"), metric("worksheets", "Timesheets")]
  },
  Finance: {
    needsYou: [
      action("verify-po", "Verify received purchase orders", "/finance"),
      action("invoice-exceptions", "Review invoice readiness exceptions", "/invoice-readiness"),
      action("amendments", "Blocked amendments", "/finance", "blocked_amendments")
    ],
    next: [
      action("billing", "Review invoice drafts and exports", "/finance"),
      action("supplier-match", "Review supplier invoices", "/procurement"),
      action("record-of-work", "Review client work records", "/reports")
    ],
    overview: [metric("invoices", "Invoices"), metric("blocked_amendments", "Blocked amendments")]
  },
  Sales: {
    needsYou: [
      action("awaiting-po", "Quotes awaiting a purchase order", "/quotations", "pending_po"),
      action("prepare-quotes", "Prepare or send quotations", "/quotations"),
      action("record-po", "Record client PO evidence", "/quotations")
    ],
    next: [
      action("enquiries", "Review new enquiries", "/quotations?view=leads"),
      action("po-status", "Check PO verification status", "/quotations"),
      action("amendments", "Review quotation amendments", "/quotations")
    ],
    overview: [metric("quotes", "Quotations"), metric("pending_po", "Awaiting a purchase order")]
  },
  Supervisor: {
    needsYou: [
      action("supervisor-review", "Timesheets awaiting your review", "/worksheets?status=Client_Acknowledged", "pending_supervisor_review"),
      action("dispatches", "Review assigned dispatches", "/job-cards"),
      action("attendance", "Review attendance", "/attendance", undefined, "attendance")
    ],
    next: [
      action("returned", "Follow up returned timesheets", "/worksheets?status=Returned_For_Correction", "returned_for_correction"),
      action("daily-sign-off", "Open daily timesheets", "/daily-timesheets"),
      action("job-cards", "Open team job cards", "/job-cards")
    ],
    overview: [metric("dispatches", "Assigned dispatches"), metric("worksheets", "Timesheets")]
  },
  Technician: {
    needsYou: [
      action("assigned-jobs", "Open my assigned jobs", "/job-cards", "dispatches"),
      action("work-record", "Record work and hours", "/worksheets"),
      action("returned", "Correct returned timesheets", "/worksheets?status=Returned_For_Correction", "returned_for_correction")
    ],
    next: [
      action("clock", "Clock in or out", "/attendance", undefined, "attendance"),
      action("site-lookup", "Find site and equipment details", "/operational-data"),
      action("field-request", "Raise a field request", "/internal-requests")
    ],
    overview: []
  },
  "Client Viewer": {
    needsYou: [
      action("own-quotes", "Check my quotations and their status", "/portal"),
      action("po-evidence", "Check whether PO evidence is needed", "/portal"),
      action("documents", "Open my documents", "/documents")
    ],
    next: [
      action("progress", "Review job progress", "/portal"),
      action("acknowledge", "Review timesheets to acknowledge", "/portal"),
      action("survey", "Open virtual surveys", "/surveys")
    ],
    overview: []
  },
  "Procurement & Stores": {
    needsYou: [
      action("requisitions", "Purchase requisitions awaiting action", "/procurement", "pendingRequisitions"),
      action("stock-receipts", "Review supplier order receipts", "/procurement")
    ],
    next: [
      action("new-pr", "Open procurement requests", "/procurement"),
      action("stock", "Review stock and reorder levels", "/inventory"),
      action("suppliers", "Review supplier records", "/procurement")
    ],
    overview: [metric("pendingRequisitions", "Pending requisitions")]
  },
  "Fleet & Facilities": {
    needsYou: [
      action("availability", "Review vehicle availability", "/fleet"),
      action("maintenance", "Review inspections and maintenance", "/fleet"),
      action("compliance", "Review compliance alerts", "/fleet")
    ],
    next: [
      action("vehicle-event", "Log a vehicle event", "/fleet"),
      action("facility-request", "Review facility requests", "/fleet"),
      action("vehicle-register", "Open the vehicle register", "/fleet")
    ],
    overview: [metric("fleetVehicles", "Vehicles in the register")]
  },
  "HSE & Quality": {
    needsYou: [
      action("incidents", "Open incidents", "/hse", "openIncidents"),
      action("record-incident", "Log an incident", "/hse"),
      action("inspections", "Review toolbox talks and PPE inspections", "/hse")
    ],
    next: [
      action("follow-up", "Follow up corrective actions", "/hse"),
      action("site-lookup", "Find site records", "/operational-data"),
      action("quality-documents", "Open quality documents", "/documents")
    ],
    overview: [metric("passedPpeInspections", "Passed PPE inspections")]
  },
  "Human Resources": {
    needsYou: [
      action("expiring", "Qualifications expiring within 30 days", "/artisans", "expiringQualifications"),
      action("missing-evidence", "Review induction and certificate evidence", "/artisans"),
      // Named for where it goes: HR has no separate workforce-profile page yet.
      action("profiles", "Open worker qualification records", "/artisans")
    ],
    next: [
      action("artisan-vault", "Open Artisan Vault entries", "/artisans"),
      action("trade-reference", "Open workforce reference data", "/operational-data"),
      action("site-documents", "Find site documents", "/documents")
    ],
    overview: [metric("qualifications", "Qualifications")]
  }
};

export function getDashboardActions(role, items, capabilities = {}) {
  return items.filter(({ route, requires }) =>
    (!requires || capabilities[requires] === true) && canAccessRoute(role, route.split(/[?#]/, 1)[0])
  );
}

export function withDashboardBadges(role, groups, counts) {
  const model = ROLE_DASHBOARDS[role];
  if (!model) return groups;
  const destinations = new Map();
  const actionable = getDashboardActions(role, [...model.needsYou, ...model.next]);
  for (const { route, count, label } of actionable) {
    const value = counts[count];
    if (!Number.isSafeInteger(value) || value <= 0 || route.includes("#")) continue;
    const [path, query] = route.split("?");
    const badge = { value, description: `${value} ${label}` };
    // Several tasks can share one page. The first positive task gets the
    // parent badge; a matching filter can retain its own independent count.
    if (!destinations.has(path)) destinations.set(path, badge);
    if (query) destinations.set(route, badge);
  }
  return groups.map((group) => ({
    ...group,
    items: group.items.map((item) => ({
      ...item,
      badge: destinations.get(item.path),
      children: item.children?.map((child) => ({
        ...child,
        badge: child.search ? destinations.get(child.path + child.search) : undefined
      }))
    }))
  }));
}
