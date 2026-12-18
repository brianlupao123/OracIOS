// Role-scoped Guide articles added by lane 03 (ORAC Guide for the 12 roles).
//
// Same shape as ARTICLES in aiWorkflowKnowledge.js plus two optional fields:
//   feature:  key from GUIDE_FEATURES. When not confirmed enabled the answer says
//             so and offers no Open button.
//   coverage: what a reader might expect here that this guide does NOT cover,
//             shown as an explicit "Not covered by this guide" block.
// Labels were checked against the sources named in `sources`; where the supplied
// source did not show a screen's labels, `coverage` says so instead of guessing.
// Role names are literals so this file has no import cycle with the catalog.

export const GUIDE_ROLE_ARTICLES_BASELINE = "orac-portal@97a1de408c8e94e33c1fcc164f1e605aed78dd74";

const HR = "Human Resources";
const PS = "Procurement & Stores";
const FF = "Fleet & Facilities";
const HQ = "HSE & Quality";
const TECH = "Technician";
const SUP = "Supervisor";
const CV = "Client Viewer";

const VAULT = "../orac-ios-frontend/src/pages/ArtisanVaultPage.jsx";
const POLICY = "../orac-ios-frontend/src/accessPolicy.js";
const NO_STATUSES = [];

export const ROLE_ARTICLES = Object.freeze([
  {
    id: "hr-worker-readiness", version: "1.0",
    title: "Check qualification and induction status before a worker is assigned",
    keywords: ["ready to be assigned", "ready to assign", "ready for assignment", "worker ready", "expiry alerts", "qualification expiry", "induction expiry", "mine_induction_expired", "artisan vault", "credentials vault"],
    destination: "artisans", feature: "artisanVault",
    sources: [VAULT, `${POLICY} (/artisans, Human Resources)`],
    summary: "The Artisan Vault shows qualification expiry counts and mine-site induction records. Dispatch uses the induction as a safety gate (Sensitive Control S-10).",
    statuses: NO_STATUSES,
    evidence: [
      "Before a field technician or artisan is dispatched to an operational plant, the site-specific induction must be verified as active.",
      "If an induction certificate is expired or missing, dispatch allocation is refused with code MINE_INDUCTION_EXPIRED.",
      "The Overview & Expiry Alerts tab counts qualifications as Valid & Current, Expiring in 90d, Expiring in 60d, Urgent Alert (30d) and Expired (Blocked)."
    ],
    roleParts: { [HR]: { do: "Open Artisan Vault and read the Overview & Expiry Alerts tab. Use the Artisan Credentials Vault tab for trade qualifications and the Mine Site Inductions tab for site inductions.", next: "Fix an expired or missing record by registering the renewed qualification or recording the induction, then let Operations know the worker can be assigned.", link: "artisans" } },
    knownLimits: ["This guide never looks up a named worker. Check the worker's records in the Vault."],
    coverage: ["The Sensitive Gate S-10 Verification tab: its content was not in the source supplied for this guide.", "Which accounts may save or change a record. The server decides; this guide does not."],
    metrics: {}
  },
  {
    id: "hr-record-qualification", version: "1.0",
    title: "Record a trade qualification",
    keywords: ["record a qualification", "register a qualification", "register qualification", "trade credential", "trade qualification", "qualification certificate"],
    destination: "artisans", feature: "artisanVault", sources: [VAULT],
    summary: "Trade qualifications are kept in the Artisan Credentials Vault tab of the Artisan Vault.",
    statuses: NO_STATUSES,
    evidence: ["Expired qualifications are counted as Expired (Blocked) on the Overview & Expiry Alerts tab."],
    roleParts: { [HR]: { do: "Open Artisan Vault, choose the Artisan Credentials Vault tab and select Register Qualification. Complete the form using its on-screen labels.", next: "Check the record appears in the Artisan Trade Credentials Registry, then glance at the Overview & Expiry Alerts counts.", link: "artisans" } },
    knownLimits: [],
    coverage: ["The fields on the Register Qualification form were not in the source supplied, so none are described.", "Uploading or scanning a certificate."],
    metrics: {}
  },
  {
    id: "hr-mine-induction", version: "1.0",
    title: "Record a mine-site induction",
    keywords: ["mine induction", "mine site induction", "mine-site induction", "record an induction", "record induction", "site induction"],
    destination: "artisans", feature: "artisanVault", sources: [VAULT],
    summary: "Mine-site inductions are kept in the Mine Site Inductions tab of the Artisan Vault.",
    statuses: NO_STATUSES,
    evidence: ["An expired or missing induction makes dispatch allocation fail with MINE_INDUCTION_EXPIRED."],
    roleParts: { [HR]: { do: "Open Artisan Vault, choose the Mine Site Inductions tab and select Record Mine Induction. Complete the form using its on-screen labels.", next: "Check the induction is listed in the Mine Site Safety Inductions Vault before Operations assigns the worker to that site.", link: "artisans" } },
    knownLimits: [],
    coverage: ["The fields on the Record Mine Induction form were not in the source supplied, so none are described."],
    metrics: {}
  },
  {
    id: "ps-procurement-lifecycle", version: "1.0",
    title: "Procurement: purchase requests, supplier orders and goods received",
    keywords: ["purchase request", "supplier po", "supplier order", "supplier orders", "goods arrived", "goods received", "goods received note", "grn", "3-way match", "three-way match", "3 way match", "buy something for a job", "procurement"],
    destination: "procurement", feature: "procurement",
    sources: ["../orac-ios-frontend/src/pages/ProcurementPage.jsx (page header)", `${POLICY} (/procurement, Procurement & Stores)`],
    summary: "The Procurement page covers purchase request (PR) intake, supplier purchase orders, Goods Received Notes (GRN), Store Issue Vouchers (SIV) and automated 3-way matching audits.",
    statuses: NO_STATUSES,
    evidence: ["The page describes itself as the place for PR intake, supplier POs, GRN, SIV and automated 3-way matching audits."],
    roleParts: { [PS]: { do: "Open Procurement. Follow a purchase request through to its supplier order, and when the goods arrive record them against that supplier order as a Goods Received Note.", next: "Compare what was ordered with what arrived using the page's 3-way matching audit.", link: "procurement" } },
    knownLimits: ["Follow the tab and button labels on screen. The source supplied for this guide shows the page's purpose but not its tab or button names."],
    coverage: ["Step-by-step tab and button names for purchase requests, supplier orders and receipts.", "Approval limits, supplier selection and budgets. No approved policy is available to the Guide."],
    metrics: {}
  },
  {
    id: "ps-store-issue", version: "1.0",
    title: "Issue stock to a job with a Store Issue Voucher",
    keywords: ["store issue voucher", "store issue", "siv", "take stock for a job", "stock for a job", "issue stock to a job", "issue stock for a job", "stock to a job"],
    destination: "procurement", feature: "procurement",
    sources: ["../orac-ios-frontend/src/pages/ProcurementPage.jsx (page header)", `${POLICY} (/procurement, /inventory, Procurement & Stores)`],
    summary: "Store Issue Vouchers (SIV) are part of the Procurement page.",
    statuses: NO_STATUSES, evidence: [],
    roleParts: { [PS]: { do: "Open Procurement and use its Store Issue Voucher (SIV) function to issue stock against a job.", next: "Confirm the voucher names the right job and items.", link: "procurement" } },
    knownLimits: [],
    coverage: ["SIV screen labels and fields. They were not in the source supplied.", "Inventory screen steps and stock movements for this role. The Guide's Inventory link is authorised only for Admin, Management and Operations."],
    metrics: {}
  },
  {
    id: "ff-vehicle-register", version: "1.0",
    title: "Fleet: check, register and update vehicles",
    keywords: ["vehicle already on the register", "on the register", "vehicle register", "vehicles registry", "register a vehicle", "register vehicle", "add a vehicle", "new vehicle", "licence expiry", "vehicle licence", "roadworthiness", "insurance expiry", "compliance report", "fleet compliance"],
    destination: "fleet", feature: "fleetHse",
    sources: ["../orac-ios-frontend/src/pages/FleetManagementPage.jsx", `${POLICY} (/fleet, Fleet & Facilities)`],
    summary: "The Vehicles Registry tab of Fleet Logistics lists the Vehicle Fleet Registry, with insurance and vehicle licence expiry dates.",
    statuses: NO_STATUSES,
    evidence: ["The page describes VID Roadworthiness Expiry Locks as Sensitive Control S-12.", "Only Admin and Fleet & Facilities see the Save expiry control for Vehicle Licence Expiry. Other roles see the date, or Missing."],
    roleParts: { [FF]: { do: "Open Fleet Logistics and choose the Vehicles Registry tab. Look for the vehicle in the Vehicle Fleet Registry before adding it. To add one, select + Register Vehicle. To update a licence date, enter it beside Vehicle Licence Expiry and select Save expiry.", next: "Check Insurance Expiry and Vehicle Licence Expiry for the vehicle. Use Compliance Report PDF for a register-wide check.", link: "fleet" } },
    knownLimits: [],
    coverage: ["What an expired roadworthiness lock blocks. The source supplied does not say.", "The fields on the Register Vehicle form.", "Licence reminder and renewal notices. These belong to the Office Operations workflow."],
    metrics: {}
  },
  {
    id: "ff-trips-and-fuel", version: "1.0",
    title: "Fleet: trips and fuel logs",
    keywords: ["trips and dispatches", "vehicle dispatch", "vehicle is going out", "vehicle going out", "close the trip", "close a trip", "log fuel", "fuel voucher", "fuel log", "odometer", "fuel and odometer"],
    destination: "fleet", feature: "fleetHse",
    sources: ["../orac-ios-frontend/src/pages/FleetManagementPage.jsx", `${POLICY} (/fleet, Fleet & Facilities)`],
    summary: "Fleet Logistics has a Trips & Dispatches tab for trips and a Fuel & Odometer Logs tab for fuel.",
    statuses: NO_STATUSES, evidence: [],
    roleParts: { [FF]: { do: "Open Fleet Logistics. Use the Trips & Dispatches tab for a vehicle's trips and the Fuel & Odometer Logs tab for fuel. + Log Fuel Voucher is on the Overview & Telemetry tab.", next: "Check the trip or fuel voucher appears in its tab after you save it.", link: "fleet" } },
    knownLimits: [],
    coverage: ["Closing a trip, driver assignment, and the fields on the trip and fuel forms. The source supplied shows the tabs and buttons only."],
    metrics: {}
  },
  {
    id: "hq-corrective-actions", version: "1.0",
    title: "Follow up a corrective action",
    keywords: ["corrective action", "corrective actions", "assign an action", "action required", "evidence reference", "independent verification"],
    destination: "hse", feature: "fleetHse",
    sources: ["../orac-ios-frontend/src/components/CorrectiveActionsPanel.jsx", `${POLICY} (/hse, HSE & Quality)`],
    summary: "The Corrective actions section lists each action with its incident, responsible person, due date, status and evidence trail.",
    statuses: NO_STATUSES,
    evidence: ["Completed actions remain open for independent verification.", "The Progress list offers the current stage and later ones only, so progress cannot be moved backwards.", "A progress note is required each time you save progress."],
    roleParts: { [HQ]: { do: "Open HSE Compliance and find the Corrective actions section. Open an action, choose the next Progress stage, write the Progress note, add an Evidence reference if you have one, and select Save progress. If you can assign actions, expand Assign an action, choose the Incident, Responsible person, Action required and Due date, then select Assign action.", next: "An incident must be recorded before an action can be assigned. Check the new progress appears in the action's evidence list.", link: "hse" } },
    knownLimits: [],
    coverage: ["The page that hosts the Corrective actions section was not in the source supplied. The link opens HSE Compliance, the HSE screen in the route policy."],
    metrics: {}
  },
  {
    id: "hq-tasks-not-covered", version: "1.0",
    title: "HSE tasks this guide does not cover yet",
    keywords: ["ppe check", "ppe", "near miss", "incident report", "report an incident", "toolbox talk", "check an induction"],
    destination: "hse", feature: "fleetHse",
    sources: [`${POLICY} (/hse, HSE & Quality)`],
    summary: "Earlier Guide drafts described PPE checks, near-miss reports, toolbox talks and induction checks, but no current code for them was available to verify, so the Guide gives no steps.",
    statuses: NO_STATUSES, evidence: [],
    roleParts: { [HQ]: { do: "This guide has no verified steps for that task in the current release.", next: "Open HSE Compliance and follow its on-screen labels, or ask your HSE lead.", link: "hse" } },
    knownLimits: [],
    coverage: ["PPE check before dispatch.", "Reporting a near miss or recording an incident.", "Recording a toolbox talk.", "Checking an induction."],
    metrics: {}
  },
  {
    id: "my-assigned-job", version: "1.0",
    title: "Find the job you are assigned to",
    keywords: ["which job am i on", "which job", "my job", "my jobs", "my assigned job", "job i am assigned to", "assigned to me", "job card", "job cards", "what am i working on"],
    destination: "worksheets",
    sources: [`${POLICY} (/job-cards)`, "src/permissions.js (viewDispatchJobCard)"],
    summary: "Job Cards is a read-only record. The server limits Supervisors and Technicians to the dispatches assigned to them.",
    statuses: NO_STATUSES,
    evidence: ["Job Cards is read-only: you cannot change a job from it."],
    roleParts: {
      [TECH]: { do: "Open Job Cards. It shows only the dispatches assigned to you.", next: "Open Timesheets to record your hours for that dispatch.", link: "jobCards" },
      [SUP]: { do: "Open Job Cards. It shows only the dispatches assigned to you.", next: "Open Timesheets to review the evidence for that dispatch.", link: "jobCards" }
    },
    knownLimits: [],
    coverage: ["A worker's total hours across several jobs. The monthly Worksheets register depends on role and feature settings and was not in the source supplied."],
    metrics: {}
  },
  {
    id: "attendance-clock", version: "1.0",
    title: "Clock in and out with your badge and PIN",
    keywords: ["how do i clock in", "how do i clock out", "clock in and out", "attendance clock", "attendance badge", "qr badge", "badge and pin"],
    destination: "dashboard",
    sources: [`${POLICY} (/attendance)`],
    summary: "Attendance clock actions use your QR badge and your PIN. Technician and Supervisor accounts hold the clock permission.",
    statuses: NO_STATUSES,
    evidence: ["While the attendance feature is switched off the server answers FEATURE_DISABLED."],
    roleParts: {
      [TECH]: { do: "Clock in and out with your QR badge and your PIN.", next: "If you are told the feature is disabled, attendance is switched off in this configuration. Ask Admin.", link: "dashboard" },
      [SUP]: { do: "Clock in and out with your QR badge and your PIN.", next: "If you are told the feature is disabled, attendance is switched off in this configuration. Ask Admin.", link: "dashboard" }
    },
    knownLimits: [],
    coverage: ["The clock screen and its on-screen steps. The Guide does not link to it: that route is not an approved Guide destination (owner approval pending).", "Issuing a badge or resetting a PIN."],
    metrics: {}
  },
  {
    id: "my-payslips", version: "1.0",
    title: "Open your payslip",
    keywords: ["my payslip", "my payslips", "payslip", "payslips", "pay slip", "protected pdf", "pdf password"],
    destination: "dashboard",
    sources: ["../orac-ios-frontend/src/components/OwnPayslipsPanel.jsx"],
    summary: "The My payslips section lists your approved payslips, each as a password-protected PDF.",
    statuses: NO_STATUSES,
    evidence: ["Only approved payslips are listed. With none, the section says No approved payslips are available.", "A payslip replaced by a newer revision is marked Superseded.", "Reveal password is available once the PDF has been issued to you. Downloading issues it."],
    roleParts: { [TECH]: { do: "Find the My payslips section. For the pay period you need, select Download protected PDF. Then select Reveal password, open the PDF with it, and select Hide password when you are finished.", next: "If a payslip you expect is missing, ask Finance.", link: "dashboard" } },
    knownLimits: [],
    coverage: ["Which page hosts My payslips. It was not in the source supplied, so the Guide cannot link to it.", "The email-my-payslip option on the same section.", "Payroll preparation and approval. These are Finance tasks."],
    metrics: {}
  },
  {
    id: "client-confirm-work", version: "1.0",
    title: "Confirm that the work was done",
    keywords: ["confirm the work", "confirm work was done", "work was done", "acknowledge the work", "awaiting client authority", "client authoriser", "client authorizer", "answer an invoice pack"],
    destination: "documents",
    sources: ["src/controllers/timesheetAcknowledgementController.js", "src/permissions.js"],
    summary: "Your organisation's named authoriser or delegate confirms submitted timesheets in the Client Portal. Once a Supervisor approves one, its completion document is available to you.",
    statuses: NO_STATUSES,
    evidence: ["You see and confirm your own organisation's timesheets only.", "If your organisation has no active authoriser, the timesheet shows Awaiting Client Authority and ORAC Sales and Admin are told.", "A client can also return a timesheet with a reason when that option is enabled."],
    roleParts: { [CV]: { do: "Open the Client Portal. Your organisation's authoriser or delegate confirms the work there. After a Supervisor approves the timesheet, open Documents for the completion document.", next: "If nobody at your organisation can confirm, ask your ORAC contact to raise it with an Admin.", link: "portal" } },
    knownLimits: [],
    coverage: ["Accepting or querying an invoice pack. The on-screen steps were not in the source supplied, so none are given.", "Payments and receipts."],
    metrics: {}
  }
]);

export const ROLE_ARTICLE_IDS = Object.freeze(ROLE_ARTICLES.map((article) => article.id));
