// Client Directory > Sales access, over HTTP through the real admin routes.
//
// Sales users only see clients where they are the main salesperson (primary_sales_owner_id)
// or in the sales team (account_team_user_ids). A client registered in the portal has
// neither, so before this screen existed no Sales user could ever see it. These tests prove:
//   - Admin and Management can choose a client's salesperson and team through the existing
//     POST /admin/commercial-ownership/assign route, and every change is audited with its reason;
//   - every other role is refused, and nothing changes;
//   - after assignment Sales 1 and Sales 2 see different clients (and those clients' quotes);
//   - the read-only Sales people list the screen uses is limited to Admin and Management and
//     carries only id, name, email and active status;
//   - Register Client can choose the main salesperson in the same request (same checks, audited).
//     The client import's own main_salesperson column is tested in importerSalesOwner.test.js.
// The portfolio rules themselves (scopeOperationalData) are not changed by this work.
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { roles } from "../src/permissions.js";
import adminRouter from "../src/modules/admin/routes.js";
import { AdminCreateClientSchema } from "../src/schemas.js";
import { createClientRecord, CLIENT_REGISTERED_OWNERSHIP_REASON } from "../src/services/masterDataService.js";

function buildDb() {
  return {
    users: [
      { id: "admin-1", name: "Admin One", email: "admin@example.invalid", role: roles.ADMIN, is_active: true, password_hash: "not-a-real-hash" },
      { id: "admin-off", name: "Old Admin", email: "old-admin@example.invalid", role: roles.ADMIN, is_active: false },
      { id: "mgmt-1", name: "Manager One", email: "manager@example.invalid", role: roles.MANAGEMENT, is_active: true },
      { id: "sales-1", name: "Sales One", email: "sales1@example.invalid", role: roles.SALES, is_active: true, password_hash: "not-a-real-hash" },
      { id: "sales-2", name: "Sales Two", email: "sales2@example.invalid", role: roles.SALES, is_active: true },
      { id: "sales-off", name: "Former Sales", email: "former@example.invalid", role: roles.SALES, is_active: false },
      { id: "fin-1", name: "Finance One", email: "finance@example.invalid", role: roles.FINANCE, is_active: true },
      { id: "ops-1", name: "Operations One", email: "ops@example.invalid", role: roles.OPERATIONS, is_active: true },
      { id: "sup-1", name: "Supervisor One", email: "sup@example.invalid", role: roles.SUPERVISOR, is_active: true },
      { id: "tech-1", name: "Technician One", email: "tech@example.invalid", role: roles.TECHNICIAN, is_active: true },
      { id: "viewer-1", name: "Client Viewer", email: "viewer@example.invalid", role: roles.CLIENT_VIEWER, client_id: "client-north", is_active: true }
    ],
    clients: [
      { id: "client-north", name: "Example North Mining", client_type: "permanent", is_active: true },
      { id: "client-south", name: "Example South Minerals", client_type: "permanent", is_active: true }
    ],
    // Neither quote names a sales owner of its own: who sees it follows the client.
    quotes: [
      { id: "q-north", client_id: "client-north", status: "Draft" },
      { id: "q-south", client_id: "client-south", status: "Draft" }
    ],
    quote_lines: [], purchase_orders: [], invoices: [], dispatch_cards: [], field_worksheets: [], daily_timesheets: [],
    audit_logs: []
  };
}

async function startServer(db) {
  let counter = 0;
  const store = {
    id(prefix) { counter += 1; return `${prefix}_test_${counter}`; },
    audit(target, actor, entityType, entityId, action, oldValues, newValues) {
      target.audit_logs.push({ actor_id: actor?.id, entity_type: entityType, entity_id: entityId, action, old_values: oldValues, new_values: newValues });
    }
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const user = db.users.find((u) => u.id === req.headers["x-test-user"]);
    req.user = user ? { id: user.id } : undefined;
    req.db = db;
    req.store = store;
    next();
  });
  app.use("/api", adminRouter);
  // Same shape as the real server: a thrown permission error becomes its status code.
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ success: false, message: err.message }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = async (user, path, body) => {
    const res = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: { "x-test-user": user, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    return { status: res.status, headers: res.headers, body: await res.json() };
  };
  return { call, close: () => new Promise((resolve) => server.close(resolve)) };
}

const assign = (clientId, ownerId, team = [], reason = "Sales access set from the Client Directory") => ({
  target_entity: "client", target_id: clientId, owner_id: ownerId, account_team_user_ids: team, reason
});
const idsOf = (response) => response.body.data.map((item) => item.id).sort();

test("a client registered in the portal is hidden from Sales until Admin chooses its salesperson", async () => {
  const db = buildDb();
  const { call, close } = await startServer(db);
  try {
    const created = await call("admin-1", "/admin/clients", { name: "Example East Mine", client_type: "permanent" });
    assert.equal(created.status, 200);
    const newId = created.body.data.id;
    assert.equal(created.body.data.primary_sales_owner_id, undefined, "registering a client does not choose a salesperson");

    for (const salesUser of ["sales-1", "sales-2"]) {
      const list = await call(salesUser, "/clients");
      assert.equal(list.status, 200);
      assert.ok(!idsOf(list).includes(newId), `${salesUser} must not see a client nobody has given them`);
    }

    const saved = await call("admin-1", "/admin/commercial-ownership/assign", assign(newId, "sales-2", [], "New client, Sales 2 looks after it"));
    assert.equal(saved.status, 200);
    assert.equal(saved.body.data.primary_sales_owner_id, "sales-2");

    assert.ok(idsOf(await call("sales-2", "/clients")).includes(newId), "Sales 2 sees the client once chosen");
    assert.ok(!idsOf(await call("sales-1", "/clients")).includes(newId), "Sales 1 still does not");
  } finally {
    await close();
  }
});

test("after assignment Sales 1 and Sales 2 see different clients and quotes; Admin and Management can both assign", async () => {
  const db = buildDb();
  const { call, close } = await startServer(db);
  try {
    // Before any assignment, neither Sales user sees either client or its quote.
    for (const salesUser of ["sales-1", "sales-2"]) {
      assert.deepEqual(idsOf(await call(salesUser, "/clients")), []);
      assert.deepEqual(idsOf(await call(salesUser, "/quotes")), []);
    }

    const byAdmin = await call("admin-1", "/admin/commercial-ownership/assign", assign("client-north", "sales-1", [], "Sales 1 looks after North from January"));
    assert.equal(byAdmin.status, 200, JSON.stringify(byAdmin.body));
    const byManagement = await call("mgmt-1", "/admin/commercial-ownership/assign", assign("client-south", "sales-2", [], "Sales 2 looks after South from January"));
    assert.equal(byManagement.status, 200, JSON.stringify(byManagement.body));

    assert.deepEqual(idsOf(await call("sales-1", "/clients")), ["client-north"]);
    assert.deepEqual(idsOf(await call("sales-2", "/clients")), ["client-south"]);
    assert.deepEqual(idsOf(await call("sales-1", "/quotes")), ["q-north"]);
    assert.deepEqual(idsOf(await call("sales-2", "/quotes")), ["q-south"]);
    // Admin's own view is unchanged: every client.
    assert.deepEqual(idsOf(await call("admin-1", "/clients")), ["client-north", "client-south"]);

    // Adding Sales 2 to North's team lets Sales 2 see North too, without taking it from Sales 1.
    const team = await call("admin-1", "/admin/commercial-ownership/assign", assign("client-north", "sales-1", ["sales-2"], "Sales 2 helps Sales 1 on North"));
    assert.equal(team.status, 200);
    assert.deepEqual(idsOf(await call("sales-1", "/clients")), ["client-north"]);
    assert.deepEqual(idsOf(await call("sales-2", "/clients")), ["client-north", "client-south"]);
    assert.deepEqual(idsOf(await call("sales-2", "/quotes")), ["q-north", "q-south"]);

    // The list shows who is assigned (the fields the Client Directory reads).
    const north = (await call("admin-1", "/clients")).body.data.find((c) => c.id === "client-north");
    assert.equal(north.primary_sales_owner_id, "sales-1");
    assert.deepEqual(north.account_team_user_ids, ["sales-2"]);

    // Every change is audited with who made it, what it was before and the reason given.
    const audits = db.audit_logs.filter((entry) => entry.action === "COMMERCIAL_OWNERSHIP_ASSIGNED");
    assert.equal(audits.length, 3);
    assert.deepEqual(audits.map((a) => a.actor_id), ["admin-1", "mgmt-1", "admin-1"]);
    assert.equal(audits[0].old_values.primary_sales_owner_id, null);
    assert.equal(audits[2].old_values.primary_sales_owner_id, "sales-1");
    assert.deepEqual(audits[2].old_values.account_team_user_ids, []);
    assert.equal(audits[2].new_values.reason, "Sales 2 helps Sales 1 on North");
  } finally {
    await close();
  }
});

test("only Admin and Management can change who looks after a client; everyone else is refused and nothing changes", async () => {
  const db = buildDb();
  const { call, close } = await startServer(db);
  try {
    for (const user of ["sales-1", "sales-2", "fin-1", "ops-1", "sup-1", "tech-1", "viewer-1", "admin-off"]) {
      const refused = await call(user, "/admin/commercial-ownership/assign", assign("client-north", "sales-1"));
      assert.equal(refused.status, 403, `${user} must be refused`);
      assert.equal(refused.body.success, false);
    }
    // A Sales user cannot give a client to themselves either.
    assert.equal((await call("sales-2", "/admin/commercial-ownership/assign", assign("client-south", "sales-2"))).status, 403);

    const north = db.clients.find((c) => c.id === "client-north");
    assert.equal(north.primary_sales_owner_id, undefined);
    assert.equal(north.account_team_user_ids, undefined);
    assert.equal(db.audit_logs.length, 0, "a refused change leaves no audit entry");
    assert.deepEqual(idsOf(await call("sales-1", "/clients")), []);
  } finally {
    await close();
  }
});

test("the existing rules still hold: active Sales users only, main salesperson not also in the team, a reason is required", async () => {
  const db = buildDb();
  const { call, close } = await startServer(db);
  try {
    const cases = [
      { body: assign("client-north", "sales-off"), status: 400, why: "disabled Sales user as main salesperson" },
      { body: assign("client-north", "fin-1"), status: 400, why: "a Finance user as main salesperson" },
      { body: assign("client-north", "sales-1", ["sales-off"]), status: 400, why: "a disabled Sales user in the team" },
      { body: assign("client-north", "sales-1", ["ops-1"]), status: 400, why: "an Operations user in the team" },
      { body: assign("client-north", "sales-1", ["sales-1"]), status: 400, why: "the main salesperson also in the team" },
      { body: assign("client-north", "sales-1", [], "short"), status: 400, why: "a reason under 10 characters" },
      { body: { target_entity: "client", target_id: "client-north", owner_id: "sales-1", account_team_user_ids: [] }, status: 400, why: "no reason" },
      { body: assign("client-missing", "sales-1"), status: 404, why: "a client that does not exist" }
    ];
    for (const { body, status, why } of cases) {
      const res = await call("admin-1", "/admin/commercial-ownership/assign", body);
      assert.equal(res.status, status, why);
      assert.equal(res.body.success, false, why);
    }
    const north = db.clients.find((c) => c.id === "client-north");
    assert.equal(north.primary_sales_owner_id, undefined, "no refused change was saved");
    assert.equal(db.audit_logs.length, 0);
  } finally {
    await close();
  }
});

test("Admin and Management can set a client back to no salesperson: the client is then hidden from every Sales user", async () => {
  const db = buildDb();
  // A quote in Sales 1's own name stays theirs whoever looks after the client (the portfolio rules are unchanged).
  db.quotes.push({ id: "q-north-own", client_id: "client-north", status: "Draft", sales_owner_id: "sales-1" });
  const { call, close } = await startServer(db);
  try {
    assert.equal((await call("admin-1", "/admin/commercial-ownership/assign", assign("client-north", "sales-1", ["sales-2"]))).status, 200);
    assert.equal((await call("admin-1", "/admin/commercial-ownership/assign", assign("client-south", "sales-2"))).status, 200);
    assert.deepEqual(idsOf(await call("sales-2", "/clients")), ["client-north", "client-south"]);

    const cleared = await call("mgmt-1", "/admin/commercial-ownership/assign", assign("client-north", null, [], "North is dormant, nobody looks after it"));
    assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
    assert.equal(cleared.body.data.primary_sales_owner_id, null);
    assert.deepEqual(cleared.body.data.account_team_user_ids, []);

    assert.deepEqual(idsOf(await call("sales-1", "/clients")), [], "the former main salesperson no longer sees the client");
    assert.deepEqual(idsOf(await call("sales-2", "/clients")), ["client-south"], "nor does the former team; other clients are untouched");
    assert.deepEqual(idsOf(await call("sales-1", "/quotes")), ["q-north-own"], "only the quote in their own name stays visible");
    assert.deepEqual(idsOf(await call("sales-2", "/quotes")), ["q-south"]);
    assert.deepEqual(idsOf(await call("admin-1", "/clients")), ["client-north", "client-south"], "Admin still sees every client");

    const entry = db.audit_logs.at(-1);
    assert.deepEqual([entry.action, entry.actor_id, entry.entity_id], ["COMMERCIAL_OWNERSHIP_ASSIGNED", "mgmt-1", "client-north"]);
    assert.deepEqual(entry.old_values, { primary_sales_owner_id: "sales-1", account_team_user_ids: ["sales-2"] });
    assert.deepEqual(entry.new_values, { primary_sales_owner_id: null, account_team_user_ids: [], reason: "North is dormant, nobody looks after it" });

    // It can be given to someone again afterwards.
    assert.equal((await call("admin-1", "/admin/commercial-ownership/assign", assign("client-north", "sales-2"))).status, 200);
    assert.deepEqual(idsOf(await call("sales-2", "/clients")), ["client-north", "client-south"]);
  } finally {
    await close();
  }
});

test("a client is never cleared by accident, by the wrong role, or half way; a quote cannot be left without an owner", async () => {
  const db = buildDb();
  Object.assign(db.clients[0], { primary_sales_owner_id: "sales-1", account_team_user_ids: ["sales-2"] });
  Object.assign(db.quotes[0], { sales_owner_id: "sales-1" });
  const before = structuredClone({ clients: db.clients, quotes: db.quotes });
  const { call, close } = await startServer(db);
  try {
    const { owner_id: _dropped, ...noOwner } = assign("client-north", null);
    const cases = [
      { user: "admin-1", body: noOwner, status: 400, why: "a missing owner is a mistake, not a clear" },
      { user: "admin-1", body: assign("client-north", ""), status: 400, why: "an empty owner is a mistake, not a clear" },
      { user: "admin-1", body: assign("client-north", null, ["sales-2"]), status: 400, why: "a team without a main salesperson", message: "A client without a main salesperson cannot keep a sales team." },
      { user: "admin-1", body: assign("client-north", null, [], "short"), status: 400, why: "a reason is still required" },
      { user: "admin-1", body: { ...assign("q-north", null), target_entity: "quote" }, status: 400, why: "a quote", message: "Only a client can be left without a sales owner." },
      { user: "admin-1", body: assign("client-missing", null), status: 404, why: "a client that does not exist" },
      ...["sales-1", "fin-1", "ops-1", "sup-1", "tech-1", "viewer-1", "admin-off"].map((user) => ({ user, body: assign("client-north", null), status: 403, why: user }))
    ];
    for (const { user, body, status, why, message } of cases) {
      const res = await call(user, "/admin/commercial-ownership/assign", body);
      assert.equal(res.status, status, why);
      if (message) assert.equal(res.body.message, message, why);
    }
    assert.deepEqual({ clients: db.clients, quotes: db.quotes }, before, "nothing changed");
    assert.equal(db.audit_logs.length, 0);
  } finally {
    await close();
  }
});

test("the Sales people list is read-only, for Admin and Management only, and carries no more than the screen needs", async () => {
  const db = buildDb();
  const { call, close } = await startServer(db);
  try {
    for (const user of ["admin-1", "mgmt-1"]) {
      const res = await call(user, "/admin/commercial-ownership/sales-people");
      assert.equal(res.status, 200, user);
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.deepEqual(res.body.data, [
        { id: "sales-off", name: "Former Sales", email: "former@example.invalid", is_active: false },
        { id: "sales-1", name: "Sales One", email: "sales1@example.invalid", is_active: true },
        { id: "sales-2", name: "Sales Two", email: "sales2@example.invalid", is_active: true }
      ]);
    }
    for (const user of ["sales-1", "fin-1", "ops-1", "sup-1", "tech-1", "viewer-1", "admin-off"]) {
      assert.equal((await call(user, "/admin/commercial-ownership/sales-people")).status, 403, `${user} must be refused`);
    }
    // Management still cannot read the full user list; the narrow list above is all it gets.
    assert.equal((await call("mgmt-1", "/users")).status, 403);
    assert.equal(db.audit_logs.length, 0);
  } finally {
    await close();
  }
});

test("Register Client can choose the main salesperson in the same step, so the new client is visible to them at once", async () => {
  const db = buildDb();
  const { call, close } = await startServer(db);
  try {
    const byAdmin = await call("admin-1", "/admin/clients", { name: "Example East Mine", client_type: "permanent", primary_sales_owner_id: "sales-2" });
    assert.equal(byAdmin.status, 200, JSON.stringify(byAdmin.body));
    const eastId = byAdmin.body.data.id;
    assert.equal(byAdmin.body.data.primary_sales_owner_id, "sales-2");
    assert.deepEqual(byAdmin.body.data.account_team_user_ids, []);
    assert.ok(idsOf(await call("sales-2", "/clients")).includes(eastId), "Sales 2 sees the new client straight away");
    assert.ok(!idsOf(await call("sales-1", "/clients")).includes(eastId), "Sales 1 does not");

    const byManagement = await call("mgmt-1", "/admin/clients", { name: "Example West Quarry", client_type: "walk_in", primary_sales_owner_id: "sales-1" });
    assert.equal(byManagement.status, 200, JSON.stringify(byManagement.body));
    assert.deepEqual(idsOf(await call("sales-1", "/clients")), [byManagement.body.data.id]);

    // The choice is audited the same way as a later Sales access change, with the registration as the reason.
    const ownership = db.audit_logs.filter((entry) => entry.action === "COMMERCIAL_OWNERSHIP_ASSIGNED");
    assert.deepEqual(ownership.map((a) => [a.actor_id, a.entity_id, a.new_values.primary_sales_owner_id]),
      [["admin-1", eastId, "sales-2"], ["mgmt-1", byManagement.body.data.id, "sales-1"]]);
    assert.equal(ownership[0].old_values.primary_sales_owner_id, null);
    assert.equal(ownership[0].new_values.reason, CLIENT_REGISTERED_OWNERSHIP_REASON);
    assert.equal(db.audit_logs.filter((entry) => entry.action === "ADMIN_CLIENT_CREATED").length, 2);

    // "Choose later" (empty) registers the client with nobody, exactly as before.
    const later = await call("admin-1", "/admin/clients", { name: "Example Later Ltd", client_type: "permanent", primary_sales_owner_id: "" });
    assert.equal(later.status, 200);
    assert.equal(later.body.data.primary_sales_owner_id, undefined);
    assert.equal(db.audit_logs.filter((entry) => entry.action === "COMMERCIAL_OWNERSHIP_ASSIGNED").length, 2);
  } finally {
    await close();
  }
});

test("Register Client refuses a salesperson who is not an active Sales user, and then creates nothing", async () => {
  const db = buildDb();
  const { call, close } = await startServer(db);
  try {
    const before = db.clients.length;
    for (const [owner, status, why] of [
      ["sales-off", 400, "a disabled Sales user"],
      ["fin-1", 400, "a Finance user"],
      ["nobody-here", 400, "an unknown person"],
      ["not a valid id!", 400, "a malformed id"]
    ]) {
      const res = await call("admin-1", "/admin/clients", { name: "Example Refused Co", client_type: "permanent", primary_sales_owner_id: owner });
      assert.equal(res.status, status, why);
      assert.equal(res.body.success, false, why);
    }
    const refused = await call("admin-1", "/admin/clients", { name: "Example Refused Co", client_type: "permanent", primary_sales_owner_id: "sales-off" });
    assert.equal(refused.body.message, "The main salesperson must be an active Sales user.");
    // Roles that may not register clients are still refused, salesperson or not.
    for (const user of ["sales-1", "fin-1", "ops-1", "viewer-1"]) {
      assert.equal((await call(user, "/admin/clients", { name: "Example Refused Co", client_type: "permanent", primary_sales_owner_id: "sales-1" })).status, 403, user);
    }
    assert.equal(db.clients.length, before, "no client was created by a refused request");
    assert.equal(db.audit_logs.length, 0);
  } finally {
    await close();
  }
});

// The import can set a main salesperson only through its own main_salesperson column, which it matches
// to a Sales user and passes as the explicit option (importerSalesOwner.test.js). An id in the row itself is ignored.
test("a salesperson id inside the create input is ignored: only the explicit option sets Sales access", () => {
  assert.equal(Object.hasOwn(AdminCreateClientSchema.shape, "primary_sales_owner_id"), false);
  const db = buildDb();
  const store = { id: () => "c_import_1", audit(target, ...rest) { target.audit_logs.push(rest); } };
  const admin = db.users.find((u) => u.id === "admin-1");
  const client = createClientRecord({ db, store, actor: admin, input: { name: "Example Sheet Row", client_type: "permanent", primary_sales_owner_id: "sales-1" } });
  assert.equal(client.primary_sales_owner_id, undefined);
  assert.equal(client.account_team_user_ids, undefined);
  assert.equal(db.audit_logs.length, 1, "only the client-created entry");
});
