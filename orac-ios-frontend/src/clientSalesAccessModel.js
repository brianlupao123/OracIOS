// Client Directory > "Sales access": which salesperson looks after each client.
//
// Sales users only see the clients they look after (and those clients' quotes, orders,
// invoices, job cards and timesheets). The server decides that from two fields on the
// client: primary_sales_owner_id (the main salesperson) and account_team_user_ids (the
// sales team). This file turns those ids into plain words for the client list, checks the
// form the same way the server does, and builds the request for the existing route
// POST /admin/commercial-ownership/assign. The server stays the authority: it repeats
// every check below and refuses anyone but Admin or Management.

export const REASON_MIN_LENGTH = 10; // orac-backend/src/schemas.js AssignCommercialOwnershipSchema

export const SALES_ACCESS_FIELDS = Object.freeze({ owner: "owner", team: "team", reason: "reason" });

export const SALES_ACCESS_FIELD_IDS = Object.freeze({
  owner: "sales-access-owner",
  team: "sales-access-team",
  reason: "sales-access-reason"
});

export const NO_SALESPERSON_TEXT = "No salesperson yet";
export const NO_SALESPERSON_EFFECT = "No Sales user can see this client until you choose one.";

// The form's value for "No salesperson", which sets a client back to nobody. It is not "" (nothing
// chosen yet, still a mistake to point out) and never reaches the server, which is sent null.
export const NO_SALESPERSON_CHOICE = "__no_salesperson__";
export const clearsSalesperson = (form) => form?.ownerId === NO_SALESPERSON_CHOICE;

export function salesPersonName(person) {
  if (!person) return "Unknown person";
  return person.name || person.email || "Unknown person";
}

export function peopleById(people = []) {
  return new Map((people || []).map((person) => [person.id, person]));
}

export function isActiveSalesPerson(person) {
  return Boolean(person) && person.is_active !== false;
}

// Only active Sales users can be chosen. The server refuses anyone else.
export function activeSalesPeople(people = []) {
  return (people || []).filter(isActiveSalesPerson);
}

function personSummary(id, byId) {
  const person = byId.get(id);
  return { id, name: salesPersonName(person), inactive: Boolean(person) && person.is_active === false, unknown: !person };
}

// What the client list shows for one client.
export function describeSalesAccess(client, byId = new Map()) {
  const ownerId = client?.primary_sales_owner_id || "";
  const teamIds = [...new Set((client?.account_team_user_ids || []).filter((id) => id && id !== ownerId))];
  const main = ownerId ? personSummary(ownerId, byId) : null;
  const team = teamIds.map((id) => personSummary(id, byId));
  const assigned = Boolean(main) || team.length > 0;
  let summary;
  if (!assigned) {
    summary = `${NO_SALESPERSON_TEXT}. ${NO_SALESPERSON_EFFECT}`;
  } else {
    const parts = [];
    parts.push(main ? `Main salesperson: ${main.name}${main.inactive ? " (account disabled)" : ""}` : "No main salesperson");
    if (team.length) parts.push(`Team: ${team.map((p) => `${p.name}${p.inactive ? " (account disabled)" : ""}`).join(", ")}`);
    summary = parts.join(". ");
  }
  // Someone listed whose account is disabled no longer sees anything, so the list flags it.
  const needsAttention = !main || main.inactive || main.unknown;
  return { assigned, main, team, summary, needsAttention };
}

// Words the client search can match, so "Sales 2" finds every client Sales 2 looks after.
export function salesAccessSearchText(client, byId = new Map()) {
  const { main, team } = describeSalesAccess(client, byId);
  return [main?.name, ...team.map((p) => p.name)].filter(Boolean).join(" ");
}

export function teamWithoutOwner(teamIds = [], ownerId = "") {
  return [...new Set((teamIds || []).filter((id) => id && id !== ownerId))];
}

// Where the form starts when the dialog opens. Anyone whose account is disabled is left
// out (the server would refuse the save) and named in `notes` so the change is not silent.
export function initialSalesAccessForm(client, people = []) {
  const byId = peopleById(people);
  const currentOwnerId = client?.primary_sales_owner_id || "";
  const owner = byId.get(currentOwnerId);
  const ownerId = isActiveSalesPerson(owner) ? currentOwnerId : "";
  const notes = [];
  if (currentOwnerId && !ownerId) {
    notes.push(owner
      ? `The current main salesperson, ${salesPersonName(owner)}, has a disabled account. Choose someone else.`
      : "The current main salesperson is no longer a Sales user. Choose someone else.");
  }
  const teamIds = [];
  for (const id of teamWithoutOwner(client?.account_team_user_ids || [], currentOwnerId)) {
    const member = byId.get(id);
    if (isActiveSalesPerson(member)) teamIds.push(id);
    else notes.push(member
      ? `${salesPersonName(member)} has a disabled account and will be taken off the team when you save.`
      : "A team member who is no longer a Sales user will be taken off the team when you save.");
  }
  return { ownerId, teamIds: teamWithoutOwner(teamIds, ownerId), reason: "", notes };
}

// The same checks the server makes, in plain words, so most mistakes are caught before sending.
export function validateSalesAccessForm(form, people = []) {
  const problems = [];
  const byId = peopleById(people);
  const ownerId = form?.ownerId || "";
  const owner = byId.get(ownerId);
  const clearing = clearsSalesperson(form);
  if (!ownerId) {
    problems.push({ field: SALES_ACCESS_FIELDS.owner, message: "Choose the main salesperson." });
  } else if (!clearing && !isActiveSalesPerson(owner)) {
    problems.push({ field: SALES_ACCESS_FIELDS.owner, message: `${salesPersonName(owner)} is not an active Sales user. Choose someone else.` });
  }
  // "No salesperson" takes the whole team off, so who was ticked no longer matters.
  const teamIds = clearing ? [] : [...new Set(form?.teamIds || [])];
  if (ownerId && teamIds.includes(ownerId)) {
    problems.push({ field: SALES_ACCESS_FIELDS.team, message: "The main salesperson can't also be in the team." });
  }
  for (const id of teamIds) {
    if (id === ownerId) continue;
    const member = byId.get(id);
    if (!isActiveSalesPerson(member)) {
      problems.push({ field: SALES_ACCESS_FIELDS.team, message: `${salesPersonName(member)} is not an active Sales user. Take them off the team.` });
    }
  }
  const reason = String(form?.reason || "").trim();
  if (!reason) {
    problems.push({ field: SALES_ACCESS_FIELDS.reason, message: "Write a short reason for this change." });
  } else if (reason.length < REASON_MIN_LENGTH) {
    problems.push({ field: SALES_ACCESS_FIELDS.reason, message: `Write a reason of at least ${REASON_MIN_LENGTH} characters.` });
  }
  return problems;
}

// The body for POST /admin/commercial-ownership/assign (AssignCommercialOwnershipSchema).
// "No salesperson" is sent as owner_id null with an empty team.
export function buildSalesAccessPayload(clientId, form) {
  const ownerId = form?.ownerId || "";
  const clearing = clearsSalesperson(form);
  return {
    target_entity: "client",
    target_id: clientId,
    owner_id: clearing ? null : ownerId,
    account_team_user_ids: clearing ? [] : teamWithoutOwner(form?.teamIds || [], ownerId),
    reason: String(form?.reason || "").trim()
  };
}

// What the page says once Sales access is saved.
export function savedSalesAccessMessage(client, byId = new Map()) {
  const { assigned, summary } = describeSalesAccess(client, byId);
  return {
    title: `Sales access saved for ${client?.name || "the client"}`,
    text: assigned ? `${summary}.` : `It has no salesperson now. ${NO_SALESPERSON_EFFECT}`
  };
}

// Register Client: the optional main salesperson is sent in the same request as the new client
// (POST /admin/clients). Empty means "choose later", so nothing is sent for it.
export const REGISTER_OWNER_FIELD = "primary_sales_owner_id";

export function registerClientPayload(values = {}) {
  const payload = { ...values };
  if (!payload[REGISTER_OWNER_FIELD]) delete payload[REGISTER_OWNER_FIELD];
  return payload;
}

// What the page says once a client is registered: who can see it now, or that nobody can yet.
export function registeredClientMessage(client, byId = new Map()) {
  const { main } = describeSalesAccess(client, byId);
  const name = client?.name || "The client";
  if (!main) return null;
  return {
    title: `${name} is registered`,
    text: `Main salesperson: ${main.name}. ${main.name} can see this client now. Use Sales access to add a sales team.`
  };
}

// The server's refusals, reworded for the people who use this screen. Anything not listed
// is shown as the server wrote it.
const SERVER_MESSAGES = [
  { match: /^Target owner must be an active Sales user\.?$/i, field: SALES_ACCESS_FIELDS.owner, message: "The main salesperson must be an active Sales user." },
  { match: /^Account team member .* must be an active Sales user\.?$/i, field: SALES_ACCESS_FIELDS.team, message: "Everyone in the sales team must be an active Sales user." },
  { match: /Primary owner cannot also appear in account_team_user_ids/i, field: SALES_ACCESS_FIELDS.team, message: "The main salesperson can't also be in the team." },
  { match: /business reason \(at least 10 characters\)/i, field: SALES_ACCESS_FIELDS.reason, message: `Write a reason of at least ${REASON_MIN_LENGTH} characters.` },
  { match: /without a main salesperson cannot keep a sales team/i, field: SALES_ACCESS_FIELDS.owner, message: "A client with no salesperson can't keep a sales team. Choose a main salesperson, or take everyone off." },
  { match: /Only Admin or Management can assign commercial ownership/i, field: null, message: "Only Admin or Management can change who looks after a client." },
  { match: /^Client not found\.?$/i, field: null, message: "This client could not be found. Refresh the page and try again." }
];

export function salesAccessServerProblem(message = "") {
  const text = String(message || "");
  const known = SERVER_MESSAGES.find((entry) => entry.match.test(text));
  if (known) return { field: known.field, message: known.message };
  return { field: null, message: text || "The change could not be saved. Try again." };
}
