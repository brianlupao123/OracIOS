// Client Directory > Sales access: choosing which salesperson looks after each client.
// The server decides who sees what; these tests check the screen says it plainly, sends the
// request the existing route expects, and is only offered to Admin and Management.
// Fictional data only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  NO_SALESPERSON_CHOICE, NO_SALESPERSON_TEXT, REASON_MIN_LENGTH, SALES_ACCESS_FIELD_IDS, activeSalesPeople, buildSalesAccessPayload,
  describeSalesAccess, initialSalesAccessForm, peopleById, registerClientPayload, registeredClientMessage,
  salesAccessSearchText, salesAccessServerProblem, savedSalesAccessMessage, teamWithoutOwner, validateSalesAccessForm
} from "../src/clientSalesAccessModel.js";
import { fieldForServerMessage } from "../src/adminEntityFormModel.js";
import { CLIENT_SALES_ACCESS_ROLES, canManageClientSalesAccess } from "../src/serverReadRules.js";

const require_ = createRequire(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const backend = (file) => fs.readFileSync(path.join(root, "../orac-backend", file), "utf8");

const PEOPLE = [
  { id: "sales-1", name: "Sales One", email: "sales1@example.invalid", is_active: true },
  { id: "sales-2", name: "Sales Two", email: "sales2@example.invalid", is_active: true },
  { id: "sales-off", name: "Former Sales", email: "former@example.invalid", is_active: false }
];
const BY_ID = peopleById(PEOPLE);

// ── What the client list shows ──────────────────────────────────────────────

test("a client with no salesperson says plainly that no Sales user can see it", () => {
  const access = describeSalesAccess({ id: "c1", name: "Example North Mining" }, BY_ID);
  assert.equal(access.assigned, false);
  assert.equal(access.needsAttention, true);
  assert.equal(access.summary, "No salesperson yet. No Sales user can see this client until you choose one.");
  assert.equal(NO_SALESPERSON_TEXT, "No salesperson yet");
});

test("an assigned client shows its main salesperson and team by name, and flags a disabled account", () => {
  const access = describeSalesAccess({ primary_sales_owner_id: "sales-1", account_team_user_ids: ["sales-2", "sales-1"] }, BY_ID);
  assert.equal(access.assigned, true);
  assert.equal(access.main.name, "Sales One");
  assert.deepEqual(access.team.map((p) => p.name), ["Sales Two"], "the main salesperson is never listed twice");
  assert.equal(access.summary, "Main salesperson: Sales One. Team: Sales Two");
  assert.equal(access.needsAttention, false);

  const disabled = describeSalesAccess({ primary_sales_owner_id: "sales-off" }, BY_ID);
  assert.equal(disabled.main.inactive, true);
  assert.equal(disabled.needsAttention, true);
  assert.equal(disabled.summary, "Main salesperson: Former Sales (account disabled)");

  const unknown = describeSalesAccess({ primary_sales_owner_id: "gone" }, BY_ID);
  assert.equal(unknown.main.name, "Unknown person");
  assert.equal(unknown.needsAttention, true);
});

test("the client search can find clients by salesperson name", () => {
  assert.equal(salesAccessSearchText({ primary_sales_owner_id: "sales-1", account_team_user_ids: ["sales-2"] }, BY_ID), "Sales One Sales Two");
  assert.equal(salesAccessSearchText({}, BY_ID), "");
});

// ── The form ────────────────────────────────────────────────────────────────

test("only active Sales users can be chosen", () => {
  assert.deepEqual(activeSalesPeople(PEOPLE).map((p) => p.id), ["sales-1", "sales-2"]);
});

test("the form starts on the current choice and names anyone it has to drop", () => {
  const start = initialSalesAccessForm({ primary_sales_owner_id: "sales-1", account_team_user_ids: ["sales-2"] }, PEOPLE);
  assert.deepEqual(start, { ownerId: "sales-1", teamIds: ["sales-2"], reason: "", notes: [] });

  const stale = initialSalesAccessForm({ primary_sales_owner_id: "sales-off", account_team_user_ids: ["sales-off", "sales-2"] }, PEOPLE);
  assert.equal(stale.ownerId, "", "a disabled main salesperson is not kept");
  assert.deepEqual(stale.teamIds, ["sales-2"]);
  assert.deepEqual(stale.notes, ["The current main salesperson, Former Sales, has a disabled account. Choose someone else."]);

  const team = initialSalesAccessForm({ primary_sales_owner_id: "sales-1", account_team_user_ids: ["sales-off"] }, PEOPLE);
  assert.deepEqual(team.teamIds, []);
  assert.deepEqual(team.notes, ["Former Sales has a disabled account and will be taken off the team when you save."]);
});

test("the form makes the same checks as the server, in plain words", () => {
  const messages = (form) => validateSalesAccessForm(form, PEOPLE).map((p) => `${p.field}: ${p.message}`);
  assert.deepEqual(messages({ ownerId: "", teamIds: [], reason: "" }), [
    "owner: Choose the main salesperson.",
    "reason: Write a short reason for this change."
  ]);
  assert.deepEqual(messages({ ownerId: "sales-off", teamIds: [], reason: "Moving the account" }), [
    "owner: Former Sales is not an active Sales user. Choose someone else."
  ]);
  assert.deepEqual(messages({ ownerId: "sales-1", teamIds: ["sales-1"], reason: "Moving the account" }), [
    "team: The main salesperson can't also be in the team."
  ]);
  assert.deepEqual(messages({ ownerId: "sales-1", teamIds: ["sales-off"], reason: "Moving the account" }), [
    "team: Former Sales is not an active Sales user. Take them off the team."
  ]);
  assert.deepEqual(messages({ ownerId: "sales-1", teamIds: [], reason: "   too short  " }), [
    `reason: Write a reason of at least ${REASON_MIN_LENGTH} characters.`
  ]);
  assert.deepEqual(messages({ ownerId: "sales-1", teamIds: ["sales-2"], reason: "Sales 2 helps from January" }), []);
});

test("the reason length matches the server's rule", () => {
  const schema = backend("src/schemas.js").match(/AssignCommercialOwnershipSchema = z\.object\(\{[\s\S]*?reason: z\.string\(\)\.trim\(\)\.min\((\d+)/);
  assert.ok(schema, "AssignCommercialOwnershipSchema reason rule not found");
  assert.equal(REASON_MIN_LENGTH, Number(schema[1]));
});

test("the request matches the existing assign route: client target, active owner, team without the owner, trimmed reason", () => {
  assert.deepEqual(buildSalesAccessPayload("client-north", { ownerId: "sales-1", teamIds: ["sales-2", "sales-2", "sales-1"], reason: "  Sales 2 helps from January " }), {
    target_entity: "client",
    target_id: "client-north",
    owner_id: "sales-1",
    account_team_user_ids: ["sales-2"],
    reason: "Sales 2 helps from January"
  });
  assert.deepEqual(teamWithoutOwner(["sales-1", "sales-2", ""], "sales-2"), ["sales-1"]);
});

test("the server's refusals are reworded in plain language and tied to the right field", () => {
  assert.deepEqual(salesAccessServerProblem("Target owner must be an active Sales user."), { field: "owner", message: "The main salesperson must be an active Sales user." });
  assert.deepEqual(salesAccessServerProblem("Account team member usr_9 must be an active Sales user."), { field: "team", message: "Everyone in the sales team must be an active Sales user." });
  assert.deepEqual(salesAccessServerProblem("Primary owner cannot also appear in account_team_user_ids"), { field: "team", message: "The main salesperson can't also be in the team." });
  assert.deepEqual(salesAccessServerProblem("A valid business reason (at least 10 characters) is required for ownership assignment."), { field: "reason", message: "Write a reason of at least 10 characters." });
  assert.deepEqual(salesAccessServerProblem("Only Admin or Management can assign commercial ownership."), { field: null, message: "Only Admin or Management can change who looks after a client." });
  assert.deepEqual(salesAccessServerProblem("Client not found."), { field: null, message: "This client could not be found. Refresh the page and try again." });
  assert.deepEqual(salesAccessServerProblem("Could not reach the server. Check your connection and try again."), { field: null, message: "Could not reach the server. Check your connection and try again." });
  // Each server message the mapping relies on is still the server's own wording.
  const controller = backend("src/controllers/adminController.js");
  const schema = backend("src/schemas.js");
  for (const text of ["Target owner must be an active Sales user.", "must be an active Sales user.`", "Only Admin or Management can assign commercial ownership.", "Client not found."]) {
    assert.ok(controller.includes(text), `adminController.js no longer says: ${text}`);
  }
  assert.ok(schema.includes("Primary owner cannot also appear in account_team_user_ids"));
  assert.ok(schema.includes("A valid business reason (at least 10 characters) is required for ownership assignment."));
});

// ── Setting a client back to no salesperson ─────────────────────────────────

test("\"No salesperson\" needs only a reason, and is sent as null with an empty team", () => {
  const form = { ownerId: NO_SALESPERSON_CHOICE, teamIds: ["sales-2", "sales-off"], reason: " North is dormant now " };
  assert.deepEqual(validateSalesAccessForm(form, PEOPLE), []);
  assert.deepEqual(buildSalesAccessPayload("client-north", form), {
    target_entity: "client", target_id: "client-north", owner_id: null, account_team_user_ids: [], reason: "North is dormant now"
  });
  assert.deepEqual(validateSalesAccessForm({ ...form, reason: "" }, PEOPLE).map((p) => p.message), ["Write a short reason for this change."]);
  // Nothing chosen is still a mistake, never a clear.
  assert.deepEqual(validateSalesAccessForm({ ...form, ownerId: "", teamIds: [] }, PEOPLE).map((p) => p.message), ["Choose the main salesperson."]);
  assert.equal(buildSalesAccessPayload("client-north", { ...form, ownerId: "" }).owner_id, "");
});

test("the server accepts null on purpose only, and its refusal is reworded", () => {
  const schema = backend("src/schemas.js");
  assert.match(schema, /owner_id: z\.string\(\)\.regex\(COMMERCIAL_ID_REGEX, "Invalid owner_id format"\)\.nullable\(\),/);
  assert.ok(schema.includes("A client without a main salesperson cannot keep a sales team."));
  assert.deepEqual(salesAccessServerProblem("A client without a main salesperson cannot keep a sales team."),
    { field: "owner", message: "A client with no salesperson can't keep a sales team. Choose a main salesperson, or take everyone off." });
});

test("after saving, the page says who looks after the client, or that nobody does", () => {
  assert.deepEqual(savedSalesAccessMessage({ name: "Example North Mining", primary_sales_owner_id: "sales-1", account_team_user_ids: ["sales-2"] }, BY_ID), {
    title: "Sales access saved for Example North Mining", text: "Main salesperson: Sales One. Team: Sales Two."
  });
  assert.deepEqual(savedSalesAccessMessage({ name: "Example North Mining", primary_sales_owner_id: null, account_team_user_ids: [] }, BY_ID), {
    title: "Sales access saved for Example North Mining", text: "It has no salesperson now. No Sales user can see this client until you choose one."
  });
  assert.match(read("src/pages/AdminPage.jsx"), /setSalesAccessMessage\(savedSalesAccessMessage\(updated \|\| salesAccessClient, salesPeopleById\)\);/);
});

// ── Who is offered the control ───────────────────────────────────────────────

test("only Admin and Management are offered Sales access, matching the server's permission", () => {
  const permissions = backend("src/permissions.js");
  const line = permissions.match(/manageCommercialOwnership: \[([^\]]*)\]/);
  assert.ok(line, "manageCommercialOwnership not found in permissions.js");
  const names = { ADMIN: "Admin", MANAGEMENT: "Management" };
  assert.deepEqual([...line[1].matchAll(/roles\.([A-Z_]+)/g)].map((m) => names[m[1]] || m[1]).sort(), [...CLIENT_SALES_ACCESS_ROLES].sort());
  assert.equal(canManageClientSalesAccess("Admin"), true);
  assert.equal(canManageClientSalesAccess("Management"), true);
  for (const role of ["Sales", "Finance", "Operations", "Supervisor", "Technician", "Client Viewer", "Human Resources", undefined]) {
    assert.equal(canManageClientSalesAccess(role), false, String(role));
  }
});

test("the Client Directory asks for the Sales people list, shows the column and offers the control only to those roles", () => {
  const page = read("src/pages/AdminPage.jsx");
  assert.match(page, /const canManageSalesAccess = canManageClientSalesAccess\(user\.role\);/);
  assert.match(page, /if \(canManageSalesAccess\) \{\s*\/\/[^\n]*\n\s*tasks\.push\(admin\.listSalesPeople\(\)/);
  assert.match(page, /const clientColumns = canManageSalesAccess\s*\? \["Client Name", "Type", "Contact Person", "Email", "Salesperson", "Status", "Actions"\]/);
  assert.match(page, /\{canManageSalesAccess && \(\s*<td className="px-6 py-4"><SalesAccessCell client=\{c\} people=\{salesPeople\} \/><\/td>/);
  assert.match(page, /\{canManageSalesAccess && \(\s*<Button[\s\S]*?Sales access\s*<\/Button>/);
  assert.match(page, /\{canManageSalesAccess && \(\s*<ClientSalesAccessDialog/);
  // A failure of the Sales people list is shown, and does not hide the clients.
  assert.match(page, /\.catch\(\(err\) => setSalesPeopleError\(err\.message\)\)/);
  // A newly registered client is flagged straight away, with the next step offered.
  assert.match(page, /No Sales user can see this client until you choose its main salesperson\./);
  assert.match(page, /Choose salesperson/);
});

test("the API client calls the existing assign route and the read-only Sales people list", async () => {
  const source = read("src/api/client.js").replaceAll("import.meta.env", "globalThis.__ORAC_TEST_ENV__");
  const store = new Map([["orac_token", "t"]]);
  globalThis.__ORAC_TEST_ENV__ = { PROD: false, VITE_API_BASE_URL: "http://api.test" };
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method || "GET", body: options.body === undefined ? undefined : JSON.parse(options.body) });
    return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) };
  };
  const { admin } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
  await admin.listSalesPeople();
  assert.deepEqual(calls.at(-1), { url: "http://api.test/admin/commercial-ownership/sales-people", method: "GET", body: undefined });
  const payload = buildSalesAccessPayload("client-north", { ownerId: "sales-1", teamIds: ["sales-2"], reason: "Sales 2 helps from January" });
  await admin.assignClientSalesAccess(payload);
  assert.deepEqual(calls.at(-1), { url: "http://api.test/admin/commercial-ownership/assign", method: "POST", body: payload });
});

// ── The real dialog and list cell, rendered ─────────────────────────────────

async function renderSalesAccess(entrySource) {
  const { buildSync } = require_("esbuild");
  const dir = fs.mkdtempSync(path.join(root, ".orac-ssr-sales-access-"));
  try {
    const entry = path.join(dir, "entry.jsx");
    fs.writeFileSync(entry, entrySource.replaceAll("@dialog", JSON.stringify(path.join(root, "src/components/ClientSalesAccessDialog.jsx"))));
    const out = path.join(dir, "entry.mjs");
    buildSync({
      entryPoints: [entry], outfile: out, bundle: true, format: "esm", platform: "node", jsx: "automatic",
      external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"], absWorkingDir: root, logLevel: "silent",
      define: { "import.meta.env": JSON.stringify({ PROD: false }) }
    });
    return await import(pathToFileURL(out).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("the dialog and list cell render in plain words, offering only active Sales users", async () => {
  const mod = await renderSalesAccess(`
    import React from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import ClientSalesAccessDialog, { SalesAccessCell } from @dialog;
    const people = ${JSON.stringify(PEOPLE)};
    const client = { id: "client-north", name: "Example North Mining", primary_sales_owner_id: "sales-1", account_team_user_ids: ["sales-2"] };
    const noop = () => {};
    // Modal opens the native dialog in a layout effect, which a static render skips (and React says so).
    const consoleError = console.error;
    console.error = (...args) => { if (!String(args[0]).includes("useLayoutEffect does nothing on the server")) consoleError(...args); };
    export const dialog = renderToStaticMarkup(<ClientSalesAccessDialog isOpen client={client} people={people} onClose={noop} onSaved={noop} save={noop} />);
    export const unassignedDialog = renderToStaticMarkup(<ClientSalesAccessDialog isOpen client={{ id: "c2", name: "Example East Mine" }} people={people} onClose={noop} onSaved={noop} save={noop} />);
    export const empty = renderToStaticMarkup(<ClientSalesAccessDialog isOpen client={client} people={[people[2]]} onClose={noop} onSaved={noop} save={noop} />);
    export const emptyAdmin = renderToStaticMarkup(<ClientSalesAccessDialog isOpen client={client} people={[]} canAddUsers onClose={noop} onSaved={noop} save={noop} />);
    export const closed = renderToStaticMarkup(<ClientSalesAccessDialog isOpen={false} client={client} people={people} onClose={noop} onSaved={noop} save={noop} />);
    export const assignedCell = renderToStaticMarkup(<SalesAccessCell client={client} people={people} />);
    export const unassignedCell = renderToStaticMarkup(<SalesAccessCell client={{ id: "c2", name: "Example East Mine" }} people={people} />);
    export const disabledCell = renderToStaticMarkup(<SalesAccessCell client={{ id: "c3", primary_sales_owner_id: "sales-off" }} people={people} />);
    console.error = consoleError;
  `);

  assert.match(mod.dialog, /Sales access: Example North Mining/);
  assert.match(mod.dialog, /Sales staff only see the clients they look after/);
  assert.match(mod.dialog, /Who looks after it now/);
  assert.match(mod.dialog, /Main salesperson: Sales One\. Team: Sales Two/);
  assert.match(mod.dialog, new RegExp(`<select[^>]*id="${SALES_ACCESS_FIELD_IDS.owner}"`));
  assert.match(mod.dialog, /<option value="sales-1">Sales One \(sales1@example\.invalid\)<\/option>/);
  assert.match(mod.dialog, /<option value="sales-2">Sales Two \(sales2@example\.invalid\)<\/option>/);
  assert.doesNotMatch(mod.dialog, /value="sales-off"/, "a disabled Sales user is never offered");
  assert.doesNotMatch(mod.dialog, /Former Sales/);
  assert.match(mod.dialog, /Sales team/);
  assert.match(mod.dialog, /These people can also see and work on this client/);
  assert.match(mod.dialog, new RegExp(`<textarea[^>]*id="${SALES_ACCESS_FIELD_IDS.reason}"`));
  assert.match(mod.dialog, /Reason for this change/);
  assert.match(mod.dialog, /Kept in the audit log\. At least 10 characters/);
  assert.match(mod.dialog, /Save sales access/);
  assert.doesNotMatch(mod.dialog, /owner_id|account_team|commercial ownership|primary_sales/i, "no technical words on screen");

  // "No salesperson" is offered only when there is someone to take off.
  assert.match(mod.dialog, new RegExp(`<option value="${NO_SALESPERSON_CHOICE}">No salesperson</option>`));
  assert.doesNotMatch(mod.unassignedDialog, new RegExp(NO_SALESPERSON_CHOICE));
  assert.match(mod.unassignedDialog, /Choose a salesperson…/);

  assert.match(mod.empty, /There are no active Sales users/);
  assert.match(mod.empty, /Ask an Admin to add a user with the role Sales first/);
  assert.doesNotMatch(mod.empty, /Save sales access/);
  assert.match(mod.emptyAdmin, /Add one under User management first, with the role Sales/);
  assert.equal(mod.closed, "");

  assert.match(mod.assignedCell, /Sales One/);
  assert.match(mod.assignedCell, /Team: Sales Two/);
  assert.match(mod.unassignedCell, /No salesperson yet/);
  assert.match(mod.unassignedCell, /No Sales user can see this client until you choose one\./);
  assert.match(mod.disabledCell, /Former Sales/);
  assert.match(mod.disabledCell, /Account disabled/);
});

// ── Register Client: choosing the main salesperson in the same step ─────────

test("Register Client sends the chosen main salesperson with the new client, and nothing for \"Choose later\"", () => {
  assert.deepEqual(registerClientPayload({ name: "Example East Mine", client_type: "permanent", primary_sales_owner_id: "sales-2" }),
    { name: "Example East Mine", client_type: "permanent", primary_sales_owner_id: "sales-2" });
  assert.deepEqual(registerClientPayload({ name: "Example East Mine", client_type: "permanent", primary_sales_owner_id: "" }),
    { name: "Example East Mine", client_type: "permanent" });
  assert.deepEqual(registerClientPayload({ name: "Example East Mine", client_type: "permanent" }), { name: "Example East Mine", client_type: "permanent" });
});

test("after registering, the page says who can see the new client, or nothing when it was left for later", () => {
  assert.deepEqual(registeredClientMessage({ name: "Example East Mine", primary_sales_owner_id: "sales-2", account_team_user_ids: [] }, BY_ID), {
    title: "Example East Mine is registered",
    text: "Main salesperson: Sales Two. Sales Two can see this client now. Use Sales access to add a sales team."
  });
  assert.equal(registeredClientMessage({ name: "Example Later Ltd" }, BY_ID), null);
});

test("a refused salesperson is pointed at the Main salesperson field of Register Client", () => {
  assert.equal(fieldForServerMessage("clients", "The main salesperson must be an active Sales user."), "primary_sales_owner_id");
  assert.equal(fieldForServerMessage("clients", "Choose the main salesperson from the list."), "primary_sales_owner_id");
  assert.equal(fieldForServerMessage("clients", "Invalid email"), "email", "the email rule is unchanged");
  const service = backend("src/services/masterDataService.js");
  assert.ok(service.includes('"The main salesperson must be an active Sales user."'), "server wording changed");
  assert.ok(backend("src/schemas.js").includes('"Choose the main salesperson from the list."'), "server wording changed");
});

test("Register Client offers only active Sales users, defaults to \"Choose later\", and only for a new client and only to Admin and Management", () => {
  const page = read("src/pages/AdminPage.jsx");
  const block = page.match(/\{!clientModal\.data && canManageSalesAccess && \(([\s\S]*?)\n          \)\}/);
  assert.ok(block, "the Main salesperson choice is shown only for a new client and only to Admin and Management");
  assert.match(block[1], /activeSalesPeople\(salesPeople\)\.length > 0/);
  assert.match(block[1], /<Select id="client-primary_sales_owner_id" name="primary_sales_owner_id" defaultValue=""/);
  assert.match(block[1], /<option value="">Choose later<\/option>/);
  assert.match(block[1], /activeSalesPeople\(salesPeople\)\.map\(/);
  assert.match(block[1], /If you choose later, no Sales user can see the client until you do\./);
  assert.match(block[1], /There are no active Sales users yet\./);
  assert.match(page, /saved = await admin\.createClient\(registerClientPayload\(payload\)\);/);
  assert.match(page, /saved = await admin\.updateClient\(clientModal\.data\.id, payload\);/, "editing a client is unchanged");
  assert.match(page, /setNewClientNotice\(registered \? null : saved\);/, "the reminder appears only when the choice was left for later");
  assert.match(page, /primary_sales_owner_id: "client-primary_sales_owner_id"/, "the error summary links to the field");
});
