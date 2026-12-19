export const roles = {
  ADMIN: "Admin",
  MANAGEMENT: "Management",
  SALES: "Sales",
  OPERATIONS: "Operations",
  TECHNICIAN: "Technician",
  SUPERVISOR: "Supervisor",
  FINANCE: "Finance",
  CLIENT_VIEWER: "Client Viewer",
  // New subsystem roles — added 2026-11-17
  PROCUREMENT: "Procurement & Stores",
  FLEET: "Fleet & Facilities",
  HSE: "HSE & Quality",
  HR: "Human Resources",
};

export const APPROVED_EMPLOYEE_ROLES = Object.freeze([
  roles.ADMIN, roles.MANAGEMENT, roles.SALES, roles.OPERATIONS, roles.TECHNICIAN, roles.SUPERVISOR,
  roles.FINANCE, roles.PROCUREMENT, roles.FLEET, roles.HSE, roles.HR
]);

export const permissions = {
  createQuote: [roles.ADMIN, roles.SALES],
  sendQuote: [roles.ADMIN, roles.SALES],
  approveQuote: [roles.ADMIN, roles.MANAGEMENT, roles.SALES],
  verifyPo: [roles.ADMIN, roles.FINANCE],
  rejectPo: [roles.ADMIN, roles.FINANCE],
  recordPo: [roles.ADMIN, roles.FINANCE, roles.SALES],
  dispatch: [roles.ADMIN, roles.OPERATIONS],
  // RATE-1: local shift time window on a dispatch. Deliberately Operations-only --
  // Admin is NOT a routine override for this one control, unlike most other
  // Operations-owned permissions in this file.
  manageDispatchScheduleWindow: [roles.OPERATIONS],
  viewDispatchRoster: [roles.ADMIN, roles.OPERATIONS, roles.SUPERVISOR],
  addTimesheet: [roles.ADMIN, roles.OPERATIONS, roles.TECHNICIAN, roles.SUPERVISOR],
  submitKioskTimesheets: [roles.ADMIN, roles.OPERATIONS],
  // Task 03: kiosk entries need Supervisor review. Only a Supervisor decides;
  // Admin/Operations may read the queue to chase it (owner decision D-K1: Admin fallback).
  reviewKioskTimesheet: [roles.SUPERVISOR],
  // Assigning the Supervisor who reviews a dispatch's kiosk entries. Not a Supervisor self-service action.
  assignDispatchSupervisor: [roles.ADMIN, roles.OPERATIONS],
  viewKioskTimesheetReview: [roles.ADMIN, roles.OPERATIONS, roles.SUPERVISOR],
  viewDispatchTimesheets: [roles.ADMIN, roles.OPERATIONS, roles.SUPERVISOR, roles.TECHNICIAN, roles.SALES],
  // Read-only operational summary. Management may read every Job Card; field
  // roles remain restricted to dispatches they are assigned to.
  viewDispatchJobCard: [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.SUPERVISOR, roles.TECHNICIAN, roles.SALES],
  addMaterials: [roles.ADMIN, roles.OPERATIONS, roles.TECHNICIAN, roles.SUPERVISOR],
  // Sales Desk (Phase 2): keys signed paper in under its OWN account. Sales is limited in the controllers to
  // paper entries (source paper_entry) that it created itself, on dispatches in its own portfolio.
  createWorksheet: [roles.ADMIN, roles.OPERATIONS, roles.TECHNICIAN, roles.SUPERVISOR, roles.SALES],
  submitWorksheet: [roles.ADMIN, roles.OPERATIONS, roles.TECHNICIAN, roles.SUPERVISOR, roles.SALES],
  reviewWorksheet: [roles.ADMIN, roles.OPERATIONS, roles.SUPERVISOR],
  createDailyTimesheet: [roles.ADMIN, roles.OPERATIONS, roles.SUPERVISOR, roles.TECHNICIAN, roles.SALES],
  submitDailyTimesheet: [roles.ADMIN, roles.OPERATIONS, roles.SUPERVISOR, roles.TECHNICIAN, roles.SALES],
  // Admin-only, reason required: reopen a reviewed Daily Time Sheet that was handled by mistake.
  reopenDailyTimesheet: [roles.ADMIN],
  reviewDailyTimesheet: [roles.ADMIN, roles.OPERATIONS, roles.SUPERVISOR],
  // Contractor payment details (EcoCash / bank). Reads are audited and never include other roles.
  viewTechnicianSettlementDetails: [roles.ADMIN, roles.FINANCE],
  // Dropdown source for Daily Time Sheet auto-fill (Trade, National ID). Read-only.
  viewTechnicianProfiles: [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.SUPERVISOR, roles.SALES],
  createContractorLog: [roles.ADMIN, roles.OPERATIONS, roles.SUPERVISOR],
  submitContractorLog: [roles.ADMIN, roles.OPERATIONS, roles.SUPERVISOR],
  reviewContractorLog: [roles.ADMIN, roles.OPERATIONS, roles.SUPERVISOR],
  // Worksheet: consolidation of approved Daily Time Sheets (hours only, no rates).
  // Technicians and Client Viewers hold none of these: a month shows colleagues' hours.
  // Approval separation of duties (submitter / builder / roster member) is enforced in the controller.
  viewWorksheetRegister: [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.SUPERVISOR, roles.SALES],
  manageWorksheetRegister: [roles.ADMIN, roles.OPERATIONS, roles.SUPERVISOR, roles.SALES],
  submitWorksheetRegister: [roles.ADMIN, roles.OPERATIONS, roles.SUPERVISOR, roles.SALES],
  reviewWorksheetRegister: [roles.ADMIN, roles.OPERATIONS, roles.SUPERVISOR],
  reconcileWorksheetRegister: [roles.ADMIN, roles.OPERATIONS],
  // Chat B — Digital Timesheets and client acknowledgement.
  // Only the client's own representative may acknowledge that client's work.
  acknowledgeWorksheet: [roles.CLIENT_VIEWER],
  viewOwnClientTimesheets: [roles.CLIENT_VIEWER],
  // A correction after acknowledgement/approval reuses the same actor set as
  // editing a draft worksheet; scoping to "own worksheet" for a Technician is
  // enforced inside the controller, same as updateWorksheet/submitWorksheet.
  reviseWorksheet: [roles.ADMIN, roles.OPERATIONS, roles.TECHNICIAN, roles.SUPERVISOR],
  downloadTimesheetPeriodPack: [roles.ADMIN, roles.OPERATIONS],
  viewTimesheetPeriodSummary: [roles.ADMIN, roles.OPERATIONS, roles.MANAGEMENT],
  approveAmendment: [roles.ADMIN, roles.FINANCE],
  invoice: [roles.ADMIN, roles.FINANCE],
  // Void an unpaid invoice (reason required; paid invoices are refused in the controller).
  // Same actor set the controller previously hard-coded; no second-person rule is added here.
  voidInvoice: [roles.ADMIN, roles.FINANCE],
  // Legacy controlled invoicing mirrors the two-person control used by the
  // separate V5 writer. Preparing a calculation never creates an invoice.
  manageLegacyInvoiceDraft: [roles.ADMIN, roles.FINANCE, roles.SALES],
  issueLegacyInvoiceDraft: [roles.ADMIN, roles.FINANCE],
  // Client invoice pack (invoicePacks.js). Sales sends the evidence, the client answers, and Finance records the
  // invoice it issued in Pastel. An amended PO needs the client's document and a second person (approveAmendment).
  sendInvoicePack: [roles.ADMIN, roles.SALES],
  decideInvoicePack: [roles.CLIENT_VIEWER],
  recordPastelInvoice: [roles.ADMIN, roles.FINANCE],
  recordClientPoAmendment: [roles.ADMIN, roles.SALES],
  // Read-only explanation of the same evidence and PO controls used by the
  // Invoice Ready report. This does not grant invoice creation.
  viewInvoiceReadiness: [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE, roles.SALES],
  exportPastel: [roles.ADMIN, roles.FINANCE],
  manageCustomerDeliveries: [roles.ADMIN, roles.OPERATIONS],
  verifyCustomerDelivery: [roles.ADMIN, roles.OPERATIONS, roles.CLIENT_VIEWER],
  viewCustomerDeliveries: [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE, roles.OPERATIONS, roles.SALES, roles.SUPERVISOR, roles.CLIENT_VIEWER],
  manageRateBooks: [roles.ADMIN, roles.FINANCE],
  viewCommercialRateBooks: [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE, roles.SALES],
  viewInternalCostBooks: [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE],
  reconcilePastelBatches: [roles.ADMIN, roles.FINANCE],
  // Technician payroll summary: certified hours only (no rates or amounts). Export to
  // Pastel stays behind exportPastel (Admin, Finance); Management is read-only.
  viewTechnicianPayroll: [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE],
  previewPayslipImport: [roles.FINANCE],
  stagePayslipImport: [roles.FINANCE],
  approvePayslipImport: [roles.FINANCE],
  viewOwnPayslips: APPROVED_EMPLOYEE_ROLES,
  reconcilePayslipDelivery: [roles.FINANCE],
  viewAudit: [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE],
  manageUsers: [roles.ADMIN],
  // The official Pastel quotation number (QU…) kept beside ORAC's own number until Finance says which one is authoritative.
  recordPastelQuoteReference: [roles.ADMIN, roles.SALES, roles.FINANCE],
  // Who may open the access-request inbox and be notified of new requests.
  // Pilot decision: Admin only. Deciding (approve/reject/issue a setup link) stays
  // behind manageUsers whatever this list says.
  viewAccessRequests: [roles.ADMIN],
  manageClients: [roles.ADMIN, roles.MANAGEMENT],
  manageAssets: [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS],
  createServiceRequest: [roles.CLIENT_VIEWER],
  viewOwnServiceRequests: [roles.CLIENT_VIEWER],
  triageServiceRequests: [roles.SALES, roles.OPERATIONS],
  convertServiceRequest: [roles.SALES, roles.OPERATIONS],
  manageCatalog: [roles.ADMIN, roles.MANAGEMENT],
  manageCompanyProfile: [roles.ADMIN, roles.MANAGEMENT],
  viewContracts: [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.CLIENT_VIEWER],
  manageContracts: [roles.ADMIN, roles.MANAGEMENT],
  manageMaintenanceSchedules: [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS],
  submitClientPo: [roles.CLIENT_VIEWER, roles.SALES, roles.ADMIN],
  manageInventory: [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS],
  // Internal Work Requests (staff to staff). Client Viewer holds none of these.
  // These lists only gate the endpoints; which sender may send which request
  // type to which recipient role is the pairing policy in
  // internalWorkRequestRules.js (a test keeps the two in step).
  createInternalWorkRequest: [roles.MANAGEMENT, roles.SALES, roles.FINANCE, roles.OPERATIONS, roles.SUPERVISOR, roles.TECHNICIAN],
  viewInternalWorkRequestOutbox: [roles.MANAGEMENT, roles.SALES, roles.FINANCE, roles.OPERATIONS, roles.SUPERVISOR, roles.TECHNICIAN],
  viewInternalWorkRequestInbox: [roles.ADMIN, roles.MANAGEMENT, roles.SALES, roles.FINANCE, roles.OPERATIONS],
  workInternalWorkRequest: [roles.ADMIN, roles.MANAGEMENT, roles.SALES, roles.FINANCE, roles.OPERATIONS],
  // Read-only, by id. Never grants any mutation.
  auditInternalWorkRequests: [roles.ADMIN],
  manageCommercialOwnership: [roles.ADMIN, roles.MANAGEMENT],
  // S-02: Maker-Checker bank change proposals. Only Admin can propose & decide.
  manageBankChangeProposals: [roles.ADMIN],
  // ── Procurement & Stores ──
  createProcurementRequest: [roles.ADMIN, roles.PROCUREMENT, roles.OPERATIONS],
  approveProcurementRequest: [roles.ADMIN, roles.MANAGEMENT, roles.PROCUREMENT],
  manageSupplierPos: [roles.ADMIN, roles.PROCUREMENT],
  receiveGoods: [roles.ADMIN, roles.PROCUREMENT],
  issueFromStore: [roles.ADMIN, roles.PROCUREMENT, roles.OPERATIONS],
  viewProcurement: [roles.ADMIN, roles.MANAGEMENT, roles.PROCUREMENT, roles.FINANCE],
  manageThreeWayMatch: [roles.ADMIN, roles.PROCUREMENT, roles.FINANCE],
  // ── Fleet & Facilities ──
  manageVehicles: [roles.ADMIN, roles.FLEET],
  dispatchVehicle: [roles.ADMIN, roles.FLEET, roles.OPERATIONS],
  logFuel: [roles.ADMIN, roles.FLEET],
  viewFleetDashboard: [roles.ADMIN, roles.MANAGEMENT, roles.FLEET],
  manageFleetCompliance: [roles.ADMIN, roles.FLEET],
  // ── HSE & Quality ──
  managePpeChecklists: [roles.ADMIN, roles.HSE, roles.SUPERVISOR],
  conductToolboxTalk: [roles.ADMIN, roles.HSE, roles.SUPERVISOR],
  reportHseIncident: [roles.ADMIN, roles.HSE, roles.OPERATIONS, roles.SUPERVISOR],
  viewHseDashboard: [roles.ADMIN, roles.MANAGEMENT, roles.HSE],
  manageHseInspections: [roles.ADMIN, roles.HSE],
  // ── Human Resources ──
  manageArtisanQualifications: [roles.ADMIN, roles.HR],
  manageMineSiteInductions: [roles.ADMIN, roles.HR, roles.HSE],
  viewHrDashboard: [roles.ADMIN, roles.MANAGEMENT, roles.HR],
  manageArtisanDispatchAllocations: [roles.ADMIN, roles.HR, roles.OPERATIONS],
  // ── Booking & Schedule (public website integration) ──
  manageBookings: [roles.ADMIN, roles.MANAGEMENT, roles.SALES],
  manageBookingSettings: [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS],
  // ── Batch C Commit 2: Client Viewer dispatch-card grants ──
  // Admin-only: create or revoke a time-limited grant that lets a named
  // Client Viewer see a specific dispatch card (no rates, billing, payroll).
  grantDispatchCardAccess: [roles.ADMIN],
  revokeDispatchCardAccess: [roles.ADMIN]
};

// Timesheet workflow packet (contract steps 3-9). Every overlay is DARK: with its
// environment flag unset, effectivePermissionRoles() returns the base list unchanged.
const S = roles.SALES, F = roles.FINANCE, A = roles.ADMIN, M = roles.MANAGEMENT, O = roles.OPERATIONS, V = roles.SUPERVISOR, T = roles.TECHNICIAN;
const NEW_PERMISSIONS = {
  // Artisan document storage (/artisan/*), 6 Dec 2026 docsys patch 0003. Deny by default:
  // before this, any signed-in user (Client Viewer included) could read or verify worker documents.
  // Full documents (numbers, file metadata) are HR/HSE/Admin only; compliance status is a redacted,
  // work-assignment view; registering and verifying stay with HR/Admin, and the verifier must differ
  // from the uploader and from the worker the document belongs to.
  viewArtisanDocuments: [A, roles.HR, roles.HSE],
  viewArtisanCompliance: [A, M, O, V, roles.HR, roles.HSE],
  registerArtisanDocument: [A, roles.HR],
  verifyArtisanDocument: [A, roles.HR],
  // Always-defined but only reachable through flag-guarded endpoints.
  viewTimesheetsRateFree: [A, M, S, O, V, F],
  viewV5BillingReadiness: [A, M, S, F],
  // Read-only commercial calculation preview. It cannot create an invoice.
  viewV5InvoicePreview: [A, M, S, F],
  manageV5MaterialAllocation: [A, S],
  approveV5Amendment: [A, F],
  manageV5AmendmentLink: [A, S],
  manageV5AmendmentCoverage: [A, S],
  // The V5 writer is a separate, dark capability. Finance/Admin prepare
  // commercial drafts and a different Finance/Admin user issues them.
  manageV5InvoiceDraft: [A, F],
  issueV5Invoice: [A, F],
  viewV5Invoice: [A, F, M],
  recordV5LineCompletion: [V],
  manageV5AmendmentSupersession: [A, F],
  manageV5AllocationRemap: [A, F],
  // V5 paper-signature evidence (dark). The client-site Supervisor has NO role; only the assigned ORAC Supervisor confirms.
  manageV5ClientSupervisorContacts: [A, S],
  recordV5PaperSignature: [A, S],
  confirmV5Timesheet: [V],
  viewV5SignatureEvidence: [A, M, S, V, F],
  manageTimesheetAuthority: [A],
  captureTimesheetPaper: [A, S],
  logPaperCustody: [A, S, O],
  viewInvoiceVariance: [A, F],
  overrideInvoiceVariance: [A, F],
  // Phase 3: certified hours vs quoted/PO hours. Everyone who reviews or invoices may see the hours position;
  // money figures are stripped server-side unless the viewer also holds viewInvoiceVariance (Sales stays rate-free).
  viewPoVariance: [A, M, S, F],
  attachPoScopeEvidence: [A, S],
  resolvePostInvoiceRevision: [A, F],
  viewPaperSampling: [A, F],
  runTimesheetReminders: [A, S],
  // Technician attendance (QR badge + six-digit PIN). Dark behind ORAC_ATTENDANCE_ENABLED; evidence only.
  viewAttendanceStatus: [A, O, V, T],
  manageAttendanceBadges: [A, O],
  // U1, 1 December 2026: this flat list is a gate only. Clearing an ACCOUNTLESS worker's PIN is credential
  // recovery and the controller further restricts it to Operations/HR, refusing Admin, to match
  // manageAttendancePinEnrolment below -- no role may start recovery it cannot finish. A technician WITH a
  // portal account keeps the unchanged Admin/Operations authority; HR is refused for that case.
  clearAttendancePin: [A, O, roles.HR],
  setOwnAttendancePin: [T],
  // U1, 1 December 2026: issue/revoke an accountless-worker kiosk PIN-enrolment challenge. Deliberately
  // HR/Operations only -- Admin is excluded, the same kind of narrowing RATE-1 established for
  // manageDispatchScheduleWindow. The controller additionally refuses to issue one for a technician who
  // already has a portal account (that case uses setOwnAttendancePin instead).
  manageAttendancePinEnrolment: [roles.HR, O],
  // Clock in/out with a badge + PIN: a Technician on their own session, or a Supervisor presenting a badge at a shared device. OWNER DECISION.
  clockAttendance: [T, V],
  // Role-scoped evidence history, Supervisor review notes (never mutates raw events), and Timesheet evidence bridge.
  viewAttendanceHistory: [A, O, V, T],
  reviewAttendanceSession: [V],
  viewAttendanceTimesheetEvidence: [A, O, V, T, S],
  // Office & Staff directory (lane 01). These gate endpoints only. An office APPOINTMENT never grants any of them:
  // account permissions come from the login role alone. Technicians raise requests but do not browse staff.
  viewOfficeDirectory: APPROVED_EMPLOYEE_ROLES.filter((role) => role !== roles.TECHNICIAN),
  manageOfficeDirectory: [A],
  // Scoped HR employment records (dates, status and two personal values). HR and Admin only.
  viewStaffEmployment: [A, roles.HR],
  manageStaffEmployment: [A, roles.HR]
};
const OVERLAYS = [
  { flag: "TIMESHEET_SALES_ACCESS",
    add: { viewWorksheetRegister: [S, F], manageWorksheetRegister: [S], submitWorksheetRegister: [S], reviewWorksheetRegister: [S], reconcileWorksheetRegister: [F], reviseWorksheet: [S] } },
  { flag: "TIMESHEET_RATE_ROW_RESTRICT",
    replace: { addTimesheet: [A, F], submitKioskTimesheets: [A, F] } },
  { flag: "TIMESHEET_OPS_RESTRICT",
    remove: { viewWorksheetRegister: [O, V], manageWorksheetRegister: [O, V], submitWorksheetRegister: [O, V], reviewWorksheetRegister: [O, V], reconcileWorksheetRegister: [O] } }
];
export function effectivePermissionRoles(permission) {
  let list = permissions[permission] || NEW_PERMISSIONS[permission] || [];
  for (const o of OVERLAYS) {
    if (process.env[o.flag] !== "enabled") continue;
    if (o.flag === "TIMESHEET_SALES_ACCESS" && process.env.NODE_ENV === "production") {
      throw new Error("Production safety violation: TIMESHEET_SALES_ACCESS cannot be enabled in production environments.");
    }
    if (o.replace?.[permission]) list = o.replace[permission];
    if (o.add?.[permission]) {
      list = [...new Set([...list, ...o.add[permission]])];
    }
    if (o.remove?.[permission]) list = list.filter((r) => !o.remove[permission].includes(r));
  }
  return list;
}

export function hasPermission(actor, permission) {
  if (!actor?.is_active || !effectivePermissionRoles(permission).includes(actor.role)) return false;
  if (permission === "viewOwnPayslips" && actor.role !== roles.TECHNICIAN) {
    return typeof actor.employee_code === "string" && Boolean(actor.employee_code.trim());
  }
  return true;
}

export function requirePermission(actor, permission) {
  if (!hasPermission(actor, permission)) {
    throw Object.assign(new Error(`Role ${actor?.role || "Unknown"} cannot perform ${permission}.`), { status: 403 });
  }
}
