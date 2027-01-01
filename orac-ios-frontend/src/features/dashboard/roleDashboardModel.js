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
      action("access-requests", "Access requests to review", "/admin?tab=access-requests", "accessRequests"),
      action("amendments", "Blocked amendments", "/finance?tab=purchase-orders", "blocked_amendments"),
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
      action("quote-decisions", "Review sent quotations", "/quotations?view=review", "reviewQuotes"),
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
      action("verify-po", "Verify received purchase orders", "/finance?tab=purchase-orders"),
      action("invoice-exceptions", "Review invoice readiness exceptions", "/invoice-readiness"),
      action("amendments", "Blocked amendments", "/finance?tab=purchase-orders", "blocked_amendments")
    ],
    next: [
      action("billing", "Review invoices and payments", "/finance?tab=settlement"),
      action("supplier-match", "Review supplier invoices", "/procurement?tab=matching"),
      action("record-of-work", "Review bills due", "/bills")
    ],
    overview: [metric("invoices", "Invoices"), metric("blocked_amendments", "Blocked amendments")]
  },
  Sales: {
    needsYou: [
      action("awaiting-po", "Awaiting client purchase order", "/quotations?status=Approved_Pending_PO", "pending_po"),
      action("prepare-quotes", "Continue draft quotations", "/quotations?status=Draft", "draftQuotes"),
      action("review-quotes", "Review sent quotations", "/quotations?view=review", "reviewQuotes")
    ],
    next: [
      action("enquiries", "Review new enquiries", "/quotations?view=leads"),
      action("po-status", "View verified orders", "/quotations?status=PO_Verified"),
      action("amendments", "Review quotation revisions", "/quotations?view=revisions")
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
      action("own-quotes", "Check my quotations and their status", "/portal?section=quotes"),
      action("po-evidence", "Check whether PO evidence is needed", "/portal?section=orders", "pending_po"),
      action("documents", "Open my documents", "/documents")
    ],
    next: [
      action("progress", "Review job progress", "/portal?section=requests"),
      action("acknowledge", "Review timesheets to acknowledge", "/portal?section=time"),
      action("survey", "Open virtual surveys", "/surveys")
    ],
    overview: []
  },
  "Procurement & Stores": {
    needsYou: [
      action("requisitions", "Review purchase requests", "/procurement?tab=prs", "pendingRequisitions"),
      action("stock-receipts", "Review goods received", "/procurement?tab=grns")
    ],
    next: [
      action("new-pr", "Supplier purchase orders", "/procurement?tab=pos"),
      action("stock", "Review stock and reorder levels", "/inventory"),
      action("suppliers", "Review store issues", "/procurement?tab=sivs")
    ],
    overview: [metric("pendingRequisitions", "Pending requisitions")]
  },
  "Fleet & Facilities": {
    needsYou: [
      action("availability", "Dispatch and return vehicles", "/fleet?tab=dispatches"),
      action("maintenance", "Grounded or under maintenance", "/fleet?tab=vehicles", "maintenanceVehicles"),
      action("compliance", "Monitor active trips", "/fleet?tab=overview", "activeTrips")
    ],
    next: [
      action("vehicle-event", "Fuel and odometer logs", "/fleet?tab=fuel"),
      action("facility-request", "Review facility requests", "/internal-requests"),
      action("vehicle-register", "Vehicle register and compliance", "/fleet?tab=vehicles")
    ],
    overview: [metric("fleetVehicles", "Vehicles in the register")]
  },
  "HSE & Quality": {
    needsYou: [
      action("incidents", "Open incidents", "/hse?tab=incidents", "openIncidents"),
      action("record-incident", "Review PPE checks", "/hse?tab=ppe"),
      action("inspections", "Review toolbox talks", "/hse?tab=toolbox")
    ],
    next: [
      action("follow-up", "Follow up corrective actions", "/hse?tab=actions"),
      action("site-lookup", "Find site records", "/operational-data"),
      action("quality-documents", "Open quality documents", "/documents")
    ],
    overview: [metric("passedPpeInspections", "Passed PPE inspections")]
  },
  "Human Resources": {
    needsYou: [
      action("expiring", "Qualifications expiring within 30 days", "/artisans", "expiringQualifications"),
      action("missing-evidence", "Review mine inductions", "/artisans?tab=inductions"),
      // Named for where it goes: HR has no separate workforce-profile page yet.
      action("profiles", "Open worker qualification records", "/artisans?tab=qualifications")
    ],
    next: [
      action("artisan-vault", "Manage employee records", "/employment"),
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
