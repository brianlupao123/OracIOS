// Pure rules for the Admin "Create / Edit user" form. The server stays the authority
// (adminController.clientLinkProblem and preparePaymentDetails); this only prevents sending what it would refuse.

import { buildAdminUserPayload } from "./lib/adminUserForm.js";

export const USER_ROLE_OPTIONS = Object.freeze([
  "Admin", "Management", "Sales", "Finance", "Operations", "Supervisor", "Technician", "Client Viewer",
  "Procurement & Stores", "Fleet & Facilities", "HSE & Quality", "Human Resources"
]);

export const USER_FIELD_IDS = { name: "user-name", email: "user-email", password: "user-password", client_id: "user-client" };

export const isClientViewer = (role) => role === "Client Viewer";
export const isTechnician = (role) => role === "Technician";

export function validateUserForm({ name, email, password, role, client_id }, { isEdit = false, clientIds } = {}) {
  const errors = [];
  if (!String(name || "").trim()) errors.push({ field: "name", message: "Enter the person's full name" });
  if (!/^\S+@\S+\.\S+$/.test(String(email || "").trim())) errors.push({ field: "email", message: "Enter a valid email address" });
  const pw = String(password || "");
  if (!isEdit && pw.length < 10) errors.push({ field: "password", message: "Enter a temporary password of at least 10 characters" });
  if (isEdit && pw && pw.length < 10) errors.push({ field: "password", message: "A new password must be at least 10 characters" });
  if (isClientViewer(role)) {
    if (!client_id) errors.push({ field: "client_id", message: "Choose the client this person belongs to" });
    else if (clientIds && !clientIds.includes(client_id)) errors.push({ field: "client_id", message: "That client is no longer available. Choose again" });
  }
  return errors;
}

export function buildUserPayload(entries, { role, clientId, isEdit = false, loadedFields = [] }) {
  const fields = { ...entries, role, client_id: isClientViewer(role) ? clientId || "" : "" };
  const preserveEmpty = isEdit
    ? ["national_id", "employee_code", "ecocash_number", "payment_method", "bank_name", "bank_account", "bank_branch"]
      .filter((field) => !loadedFields.includes(field))
    : [];
  return buildAdminUserPayload(Object.entries(fields), { editing: isEdit, preserveEmpty });
}

// B5c: point a server refusal at its field. Today only the duplicate-email rule (HTTP 409, e881a05).
export function serverProblemField(message) {
  return /email already exists/i.test(String(message || "")) ? "email" : null;
}
