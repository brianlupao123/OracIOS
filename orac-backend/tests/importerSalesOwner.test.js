// Client import: the optional main_salesperson column.
//
// A row can name its client's main salesperson by email address or full name. That Sales user can
// see the client straight away, exactly as if Admin had chosen them with Register Client or Sales
// access. A name the sheet cannot match stops the whole file, and setting a salesperson needs the
// same permission as Sales access. The portfolio rules themselves (scopeOperationalData) are unchanged.
//
// Synthetic data only. HTTP tests use their own temporary JSON store and a local server on 127.0.0.1.
import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import apiRouter from "../src/router.js";
import { persistenceMiddleware } from "../src/persistenceMiddleware.js";
import { createStore } from "../src/store.js";
import { generateToken } from "../src/middleware/auth.js";
import {
  IMPORT_ENTITIES, ImportError, SALES_OWNER_COLUMN, analyseCsv, commitImport, previewImport, resolveSalesOwner, sha256Text
} from "../src/importers/masterDataImport.js";
import { CLIENT_IMPORTED_OWNERSHIP_REASON } from "../src/services/masterDataService.js";

const clients = IMPORT_ENTITIES.clients;
const HEADER = "name,client_type,contact_person,email,main_salesperson";

// ── Matching a cell to a Sales user ───────────────────────────────────────────

const PEOPLE = [
  { id: "s1", name: "Sales One", email: "one@example.invalid", is_active: true },
  { id: "s2", name: "Sales Two", email: "two@example.invalid", is_active: true },
  { id: "s2-old", name: "Sales Two", email: "old-two@example.invalid", is_active: false },
  { id: "p1", name: "Pat Same", email: "pat1@example.invalid", is_active: true },
  { id: "p2", name: "Pat Same", email: "pat2@example.invalid", is_active: true },
  { id: "gone", name: "Gone Person", email: "gone@example.invalid", is_active: false }
];

test("a main_salesperson cell matches a Sales user by email or full name, in any capitals", () => {
  assert.deepEqual(resolveSalesOwner("one@example.invalid", PEOPLE), { id: "s1" });
  assert.deepEqual(resolveSalesOwner("  ONE@Example.Invalid ", PEOPLE), { id: "s1" });
  assert.deepEqual(resolveSalesOwner("sales one", PEOPLE), { id: "s1" });
  // A disabled account with the same name does not get in the way of the active one.
  assert.deepEqual(resolveSalesOwner("Sales Two", PEOPLE), { id: "s2" });
  // Two active people with one name: the email decides.
  assert.deepEqual(resolveSalesOwner("pat2@example.invalid", PEOPLE), { id: "p2" });
});

test("a cell that names nobody, a disabled account or two people is refused in plain words", () => {
  assert.deepEqual(resolveSalesOwner("Nobody Here", PEOPLE), {
    code: "SALESPERSON_UNKNOWN",
    message: 'No Sales user has the email or name "Nobody Here". Check the spelling, or empty the cell and choose the salesperson later.'
  });
  assert.deepEqual(resolveSalesOwner("gone@example.invalid", PEOPLE), {
    code: "SALESPERSON_INACTIVE", message: "Gone Person is not an active Sales user. Choose someone else, or empty the cell."
  });
  assert.equal(resolveSalesOwner("old-two@example.invalid", PEOPLE).code, "SALESPERSON_INACTIVE");
  assert.deepEqual(resolveSalesOwner("pat same", PEOPLE), {
    code: "SALESPERSON_AMBIGUOUS", message: 'More than one Sales user is called "pat same". Type their email address instead.'
  });
  assert.equal(resolveSalesOwner("one@example.invalid", []).code, "SALESPERSON_UNKNOWN");
});

test("the column is optional, an empty cell means choose later, and it never reaches the form schema", () => {
  assert.ok(clients.columns.some((c) => c.name === SALES_OWNER_COLUMN && c.required === false));
  assert.equal(IMPORT_ENTITIES.catalog_items.salesOwnerColumn, undefined, "catalog items have no salesperson");
  const csv = `${HEADER}\nA Co,Mine,,,Sales One\nB Co,Mine,,,\nC Co,Mine,,,Nobody\n`;
  const { rows } = analyseCsv(clients, csv, { salesPeople: PEOPLE });
  assert.deepEqual(rows.map((r) => [r.status, r.salesOwnerId]), [["ok", "s1"], ["ok", ""], ["error", ""]]);
  assert.deepEqual(rows[0].parsed, { name: "A Co", client_type: "Mine", contact_person: "", email: "" });
  assert.equal(rows[0].values.main_salesperson, "Sales One", "the preview still shows what was typed");
  assert.deepEqual(rows[2].errors.map((e) => [e.field, e.code]), [["main_salesperson", "SALESPERSON_UNKNOWN"]]);
  // A file without the column is read exactly as before.
  const old = analyseCsv(clients, "name,client_type\nD Co,Mine\n", { salesPeople: PEOPLE });
  assert.deepEqual(old.rows.map((r) => [r.status, r.salesOwnerId]), [["ok", ""]]);
});

test("setting a salesperson needs the Sales access permission, checked before anything is created", () => {
  const db = {
    users: [{ id: "s1", role: "Sales", name: "Sales One", email: "one@example.invalid", is_active: true }],
    clients: [], import_jobs: [], audit_logs: []
  };
  const store = { id: (p) => `${p}_1`, audit(target, ...rest) { target.audit_logs.push(rest); } };
  // No real role may import clients without also having manageCommercialOwnership, so a Finance
  // account stands in for one: the import's own check must come first and create nothing.
  const finance = { id: "f1", role: "Finance", is_active: true };
  const csv = `${HEADER}\nA Co,Mine,,,Sales One\n`;
  const preview = previewImport(clients, csv, db, finance);
  assert.equal(preview.can_commit, false);
  assert.deepEqual(preview.file_errors.map((e) => e.code), ["SALESPERSON_NOT_ALLOWED"]);
  assert.throws(
    () => commitImport({ entity: clients, db, store, actor: finance, nowMs: Date.now(),
      body: { csv_content: csv, confirmation: "IMPORT_CLIENTS", expected_row_count: 1, file_sha256: sha256Text(csv) } }),
    (e) => e instanceof ImportError && e.status === 403 && e.code === "SALESPERSON_NOT_ALLOWED"
      && e.message === "Only Admin or Management can set the main salesperson. Empty the main_salesperson column, or ask an Admin to import the file.");
  assert.equal(db.clients.length, 0);
  assert.equal(db.audit_logs.length, 0);
  // The same file with the cell emptied is not refused for this reason.
  const admin = { id: "a1", role: "Admin", is_active: true };
  assert.equal(previewImport(clients, csv, db, admin).can_commit, true);
});

// ── Over HTTP, through the real routes ────────────────────────────────────────

function buildApp(store) {
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use("/api", persistenceMiddleware(store));
  app.use("/api", apiRouter);
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ success: false, message: err.message || "Internal server error." }));
  return app;
}

async function withApp(run) {
  const dir = mkdtempSync(join(tmpdir(), "orac-import-sales-"));
  const file = join(dir, "db.json");
  const store = createStore(file);
  const server = await new Promise((resolve) => { const s = buildApp(store).listen(0, "127.0.0.1", () => resolve(s)); });
  const url = `http://127.0.0.1:${server.address().port}/api`;
  const db = () => JSON.parse(readFileSync(file, "utf8"));
  try {
    // Fictional extra Sales users next to the seed's u_sales ("Sales User", sales@orac.co.zw).
    const data = db();
    const template = data.users.find((u) => u.id === "u_sales");
    data.users.push(
      { ...template, id: "u_sales_2", name: "Example Sales Two", email: "sales2@example.invalid" },
      { ...template, id: "u_sales_off", name: "Example Former Sales", email: "former@example.invalid", is_active: false }
    );
    writeFileSync(file, JSON.stringify(data));
    const tokenFor = (id) => generateToken(db().users.find((u) => u.id === id));
    await run({ url, db, tokenFor });
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
}

async function call(url, method, path, token, body) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${url}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, json: await response.json() };
}

const commitBody = (csv) => ({
  csv_content: csv, confirmation: "IMPORT_CLIENTS", expected_row_count: csv.split("\n").filter(Boolean).length - 1, file_sha256: sha256Text(csv)
});
const IMPORTED = ["Alpha Import Co", "Beta Import Co", "Gamma Import Co"];
const visibleImported = async (url, token) =>
  (await call(url, "GET", "/clients", token)).json.data.map((c) => c.name).filter((n) => IMPORTED.includes(n)).sort();

test("an imported client is visible straight away to the salesperson its row names, and to no other", async () => {
  await withApp(async ({ url, db, tokenFor }) => {
    const csv = `${HEADER}\nAlpha Import Co,Mine,,,SALES@orac.co.zw\nBeta Import Co,Plant,,,example sales two\nGamma Import Co,Mine,,,\n`;
    const preview = await call(url, "POST", "/imports/clients/preview", tokenFor("u_management"), { csv_content: csv });
    assert.equal(preview.status, 200);
    assert.equal(preview.json.data.ok_count, 3);
    assert.equal(preview.json.data.with_salesperson_count, 2);
    assert.equal(preview.json.data.without_salesperson_count, 1);
    assert.equal(preview.json.data.can_commit, true);
    assert.ok(preview.json.data.rows.every((r) => !Object.hasOwn(r, "salesOwnerId") && !Object.hasOwn(r, "parsed")));

    const auditBefore = db().audit_logs.length;
    const commit = await call(url, "POST", "/imports/clients/commit", tokenFor("u_management"), commitBody(csv));
    assert.equal(commit.status, 201, JSON.stringify(commit.json));
    const after = db();
    const byName = Object.fromEntries(after.clients.filter((c) => IMPORTED.includes(c.name)).map((c) => [c.name, c]));
    assert.equal(byName["Alpha Import Co"].primary_sales_owner_id, "u_sales");
    assert.equal(byName["Beta Import Co"].primary_sales_owner_id, "u_sales_2");
    assert.deepEqual(byName["Beta Import Co"].account_team_user_ids, []);
    assert.equal(byName["Gamma Import Co"].primary_sales_owner_id, undefined, "an empty cell leaves the client for later");

    // Each Sales user sees only the imported client that names them; the one with no salesperson is seen by neither.
    assert.deepEqual(await visibleImported(url, tokenFor("u_sales")), ["Alpha Import Co"]);
    assert.deepEqual(await visibleImported(url, tokenFor("u_sales_2")), ["Beta Import Co"]);
    // Management, who imported them, sees all three.
    assert.deepEqual(await visibleImported(url, tokenFor("u_management")), IMPORTED);

    // Audited like a Sales access change, with the import as the reason. The job entry stays free of cell values.
    const newAudit = after.audit_logs.slice(auditBefore);
    const ownership = newAudit.filter((a) => a.action === "COMMERCIAL_OWNERSHIP_ASSIGNED");
    assert.deepEqual(ownership.map((a) => [a.entity_id, a.new_values.primary_sales_owner_id, a.new_values.reason, a.actor_id]), [
      [byName["Alpha Import Co"].id, "u_sales", CLIENT_IMPORTED_OWNERSHIP_REASON, "u_management"],
      [byName["Beta Import Co"].id, "u_sales_2", CLIENT_IMPORTED_OWNERSHIP_REASON, "u_management"]
    ]);
    const jobAudit = JSON.stringify(newAudit.filter((a) => a.action === "IMPORT_CLIENTS_COMMITTED"));
    assert.ok(!/sales@orac|example sales two/i.test(jobAudit));
  });
});

test("a salesperson the sheet cannot match stops the whole file: the preview names the row, and nothing is created", async () => {
  await withApp(async ({ url, db, tokenFor }) => {
    const csv = `${HEADER}\nAlpha Import Co,Mine,,,Sales User\nBeta Import Co,Mine,,,former@example.invalid\nGamma Import Co,Mine,,,No Such Person\n`;
    const preview = await call(url, "POST", "/imports/clients/preview", tokenFor("u_admin"), { csv_content: csv });
    assert.equal(preview.json.data.can_commit, false);
    assert.deepEqual(preview.json.data.rows.map((r) => [r.row, r.status, r.errors.map((e) => `${e.field}:${e.code}`).join()]), [
      [1, "ok", ""],
      [2, "error", "main_salesperson:SALESPERSON_INACTIVE"],
      [3, "error", "main_salesperson:SALESPERSON_UNKNOWN"]
    ]);
    const before = db();
    const commit = await call(url, "POST", "/imports/clients/commit", tokenFor("u_admin"), commitBody(csv));
    assert.equal(commit.status, 400);
    assert.equal(commit.json.code, "ROW_ERRORS");
    const after = db();
    assert.equal(after.clients.length, before.clients.length);
    assert.equal(after.audit_logs.length, before.audit_logs.length);
    assert.deepEqual(after.import_jobs, before.import_jobs);
  });
});

test("the client template has the main_salesperson column; roles that may not import are still refused", async () => {
  await withApp(async ({ url, tokenFor }) => {
    const template = await call(url, "GET", "/imports/clients/template", tokenFor("u_admin"));
    assert.equal(template.json.data.csv_content, `${HEADER}\r\n`);
    const csv = `${HEADER}\nAlpha Import Co,Mine,,,Sales User\n`;
    for (const id of ["u_sales", "u_finance", "u_ops", "u_tech", "u_supervisor", "u_client"]) {
      assert.equal((await call(url, "POST", "/imports/clients/commit", tokenFor(id), commitBody(csv))).status, 403, id);
    }
  });
});
