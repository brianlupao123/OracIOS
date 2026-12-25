// Copies of a few server read rules, so screens do not ask for data the server will refuse.
// The server stays the authority: every screen that uses these still handles a refusal.
// tests/serverReadRules.test.js fails if any list drifts from its source:
//   collection reads    orac-backend/src/controllers/coreController.js (users, mine_sites, equipment_tags)
//   internal requests   orac-backend/src/permissions.js (createInternalWorkRequest, viewInternalWorkRequestOutbox,
//                       viewInternalWorkRequestInbox)
//   survey assignments  orac-backend/src/modules/surveys/appointments.js (mySurveyAssignments)
//   client sales access orac-backend/src/permissions.js (manageCommercialOwnership)
export const COLLECTION_READ_ROLES = Object.freeze({
  users: Object.freeze(["Admin"]),
  mine_sites: Object.freeze(["Admin", "Management", "Operations"]),
  equipment_tags: Object.freeze(["Admin", "Management", "Operations"])
});

// Sending a request and reading "My requests" (the server checks each separately; the lists are the same today).
export const INTERNAL_REQUEST_SENDER_ROLES = Object.freeze(["Management", "Sales", "Finance", "Operations", "Supervisor", "Technician"]);
export const INTERNAL_REQUEST_OUTBOX_ROLES = Object.freeze(["Management", "Sales", "Finance", "Operations", "Supervisor", "Technician"]);
export const INTERNAL_REQUEST_INBOX_ROLES = Object.freeze(["Admin", "Management", "Sales", "Finance", "Operations"]);

// Staff who can be given a survey visit.
export const SURVEY_ASSIGNEE_ROLES = Object.freeze(["Operations", "Supervisor", "Sales"]);

// Who may see and change which salesperson looks after each client (Client Directory > Sales access).
// The same roles read the Sales people list and save a change.
export const CLIENT_SALES_ACCESS_ROLES = Object.freeze(["Admin", "Management"]);

export function canManageClientSalesAccess(role) {
  return CLIENT_SALES_ACCESS_ROLES.includes(role);
}

export function canReadCollection(role, name) {
  return Boolean(COLLECTION_READ_ROLES[name]?.includes(role));
}
