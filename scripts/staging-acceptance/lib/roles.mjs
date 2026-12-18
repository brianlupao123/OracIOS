// The 12 ORAC login roles, in the order used by orac-backend/src/permissions.js.
// A test compares these names with that file in the full checkout.
export const ROLE_NAMES = Object.freeze([
  "Admin",
  "Management",
  "Sales",
  "Operations",
  "Technician",
  "Supervisor",
  "Finance",
  "Client Viewer",
  "Procurement & Stores",
  "Fleet & Facilities",
  "HSE & Quality",
  "Human Resources"
]);

export const FICTIONAL_JOB = Object.freeze({
  id: "fictional-client-job",
  references: Object.freeze(["Q-0028", "JOB-0010", "ORAC-UAT-INV-181226"])
});

// "Full workflow completion" is only defined where HANDOFF.md names the role's part in the fictional job.
// A null definition is a company decision, not a pass: the checklist lists it as undefined.
export const WORKFLOW_DEFINITIONS = Object.freeze({
  Management: "Management stage (quotation approval) of the fictional client job",
  Sales: "Sales stage (quotation Q-0028) of the fictional client job",
  Operations: "Operations stage (JOB-0010) of the fictional client job",
  Supervisor: "Supervisor stage (signed paper attached, hours acknowledged) of the fictional client job",
  Finance: "Finance stage (invoice ORAC-UAT-INV-181226, receipt, remaining balance) of the fictional client job",
  "Client Viewer": "Client stage (invoice acceptance after simulated sharing) of the fictional client job"
});

export const READ_REFUSAL_STEPS = Object.freeze(["signin", "permitted_read", "refusal"]);

export function workflowDefinition(role) {
  return WORKFLOW_DEFINITIONS[role] ?? null;
}
