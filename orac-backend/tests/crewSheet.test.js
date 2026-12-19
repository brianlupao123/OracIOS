// Signed crew sheets end to end, through the real router and sign-in tokens, on both stores.
// The PostgreSQL run needs ORAC_TEST_DATABASE_URL (a database whose name contains "test"); it works in its own schema.
import test, { describe, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import pg from "pg";
import { createStore as createJsonStore, normalizeDb, withoutEmbeddedFiles } from "../src/store.js";
import { createStore as createPostgresStore } from "../src/postgresStore.js";
import { ensureTableExists, sslConfig } from "../src/pool.js";
import { persistenceMiddleware } from "../src/persistenceMiddleware.js";
import { createScopedJsonParser } from "../src/middleware/jsonBodyLimit.js";
import { generateToken } from "../src/middleware/auth.js";
import apiRouter from "../src/router.js";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
// A distinct, valid-looking picture of about `kb` kilobytes.
const picture = (label, kb = 4) => Buffer.concat([PNG, Buffer.from(label.padEnd(kb * 1024, "."))]);
const dataUrl = (buffer, mime = "image/png") => `data:${mime};base64,${buffer.toString("base64")}`;

const person = (id, role, extra = {}) => ({ id, name: id.replace("u_", "").replace(/_/g, " "), email: `${id}@fx.test`, role, is_active: true, ...extra });
const CREW = ["u_anna", "u_ben", "u_cara"];

function fixture() {
  return normalizeDb({
    users: [
      person("u_sales", "Sales"), person("u_sales2", "Sales"), person("u_admin", "Admin"), person("u_super", "Supervisor"), person("u_super2", "Supervisor"),
      person("u_client", "Client Viewer", { client_id: "c_mine" }), person("u_client2", "Client Viewer", { client_id: "c_other" }),
      person("u_finance", "Finance"), person("u_hr", "Human Resources"), person("u_ops", "Operations"),
      ...CREW.map((id) => person(id, "Technician", { trade: "Fitter" }))
    ],
    clients: [{ id: "c_mine", name: "Fictional Mine", primary_sales_owner_id: "u_sales" }, { id: "c_other", name: "Other Mine", primary_sales_owner_id: "u_sales" }],
    quotes: [
      { id: "q1", client_id: "c_mine", prepared_by: "u_sales", status: "Field_Dispatch" },
      { id: "q2", client_id: "c_mine", prepared_by: "u_sales", status: "Field_Dispatch" },
      { id: "q3", client_id: "c_other", prepared_by: "u_sales", status: "Field_Dispatch" }
    ],
    dispatch_cards: [
      { id: "dc1", dispatch_number: "JOB-1", quotation_id: "q1", supervisor_id: "u_super", assigned_technician_ids: CREW, status: "In_Progress" },
      { id: "dc2", dispatch_number: "JOB-2", quotation_id: "q2", supervisor_id: "u_super", assigned_technician_ids: CREW, status: "In_Progress" },
      { id: "dc3", dispatch_number: "JOB-3", quotation_id: "q3", supervisor_id: "u_super2", assigned_technician_ids: CREW, status: "In_Progress" }
    ]
  }, { seedDemoRecords: false });
}

const row = (technician_id, normal, over = {}) => ({
  dispatch_card_id: "dc1", work_date: "2026-12-01", technician_id, activity: "Pump overhaul",
  hours_breakdown: { normal, ot_15: 0, ot_20: 0 }, ...over
});
const sheet = (rows, over = {}) => ({
  client_request_id: randomUUID(), client_paper_reference: "Book 42 sheet 15", signatory_name_on_paper: "T. Example", rows, ...over
});

async function start(store) {
  const app = express();
  app.use(createScopedJsonParser());
  app.use("/api", persistenceMiddleware(store));
  app.use("/api", apiRouter);
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ success: false, message: err.message }));
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const roleOf = Object.fromEntries(fixture().users.map((u) => [u.id, u.role]));
  const send = async (method, id, path, body) => {
    const res = await fetch(base + (path.startsWith("/api") ? path : `/api${path}`), {
      method, headers: { Authorization: `Bearer ${generateToken({ id, email: `${id}@fx.test`, role: roleOf[id], is_active: true })}`, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const bytes = Buffer.from(await res.arrayBuffer());
    const json = (res.headers.get("content-type") || "").includes("json") ? JSON.parse(bytes.toString()) : null;
    return { status: res.status, headers: res.headers, bytes, json, data: json?.data };
  };
  return {
    get: (id, path) => send("GET", id, path), post: (id, path, body) => send("POST", id, path, body), patch: (id, path, body) => send("PATCH", id, path, body),
    upload: async (id, buffer, over = {}) => send("POST", id, "/paper-files", { dispatch_card_id: "dc1", filename: "sheet.png", content: dataUrl(buffer), ...over }),
    saved: async () => { const { db, release } = await store.read({ lock: false }); await store.release(release); return db; },
    stop: () => new Promise((resolve) => server.close(resolve))
  };
}

const jsonStore = async () => {
  const store = createJsonStore(join(mkdtempSync(join(tmpdir(), "orac-crew-")), "db.json"));
  const { release } = await store.read();
  store.write(fixture(), release);
  return { store, close: async () => {} };
};

async function postgresStore() {
  const url = process.env.ORAC_TEST_DATABASE_URL;
  assert.match(new URL(url).pathname, /test/i, "the database name must contain 'test'");
  const schema = `crew_${randomUUID().replace(/-/g, "")}`;
  const admin = new pg.Pool({ connectionString: url, ssl: sslConfig(url), max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: url, ssl: sslConfig(url), max: 4, options: `-c search_path=${schema}` });
  await ensureTableExists(pool);
  await pool.query("INSERT INTO store (id, data) VALUES ('main', $1)", [fixture()]);
  return {
    store: createPostgresStore(null, pool), pool, reopen: () => createPostgresStore(null, pool),
    close: async () => { await pool.end(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); }
  };
}

const noDatabase = process.env.ORAC_TEST_DATABASE_URL ? false : "ORAC_TEST_DATABASE_URL is not set; real PostgreSQL run skipped.";

for (const [name, open, skip] of [["JSON store", jsonStore, false], ["PostgreSQL store", postgresStore, noDatabase]]) {
  describe(`crew sheet, ${name}`, { skip }, () => {
    const opened = [];
    after(async () => { for (const { app, box } of opened) { await app.stop(); await box.close(); } });
    const ready = async () => { const box = await open(); const app = await start(box.store); opened.push({ app, box }); return { ...app, box }; };

    test("one sheet, three workers and two dates become six Timesheets that share one stored file", async () => {
      const app = await ready();
      const photo = picture("sheet one");
      const file = (await app.upload("u_sales", photo)).data;
      assert.equal(file.content_base64, undefined, "the reply carries the details, not the bytes");
      const rows = ["2026-12-01", "2026-12-02"].flatMap((work_date) => CREW.map((id, i) => row(id, 7 + i, { work_date })));
      const body = sheet(rows, { paper_file_id: file.id, submit: true });
      const first = await app.post("u_sales", "/field_worksheets/paper-sheet", body);
      assert.equal(first.status, 200, first.json.message);
      assert.deepEqual([first.data.count, first.data.hours, first.data.status], [6, 48, "Submitted"]);

      const db = await app.saved();
      assert.deepEqual(db.field_worksheets.map((w) => [w.technician_id, w.work_date, w.hours]), rows.map((r) => [r.technician_id, r.work_date, r.hours_breakdown.normal]));
      assert.ok(db.field_worksheets.every((w) => w.paper_file_id === file.id && w.source === "paper_entry" && w.created_by === "u_sales" && w.paper_entry.scan_hash === file.sha256));
      assert.equal(db.paper_files.length, 1);

      // The same tap again, then the same paper typed again: nothing is added either time.
      const again = await app.post("u_sales", "/field_worksheets/paper-sheet", body);
      assert.deepEqual([again.status, again.data.replayed, again.data.worksheet_ids], [200, true, first.data.worksheet_ids]);
      const retyped = await app.post("u_sales", "/field_worksheets/paper-sheet", { ...body, client_request_id: randomUUID() });
      assert.equal(retyped.status, 422);
      assert.deepEqual(retyped.json.issues.map((i) => [i.row, i.code]), rows.map((_, i) => [i + 1, "DUPLICATE_TIMESHEET"]));
      assert.equal((await app.saved()).field_worksheets.length, 6);

      for (const id of ["u_sales", "u_client", "u_super", "u_admin", "u_ops"]) {
        const opened = await app.get(id, `/paper-files/${file.id}`);
        assert.equal(opened.status, 200, id);
        assert.ok(opened.bytes.equals(photo), `${id} sees the exact file`);
        assert.equal(opened.headers.get("content-type"), "image/png");
      }
      // Another client, an unassigned Supervisor, a crew member (the sheet names others), and office roles without Timesheets.
      for (const id of ["u_client2", "u_super2", "u_anna", "u_finance", "u_hr"]) {
        assert.equal((await app.get(id, `/paper-files/${file.id}`)).status, 404, id);
      }
      assert.equal((await app.get("u_sales", "/paper-files/pfile_missing")).status, 404);
    });

    test("one refused row saves nothing and names the row", async () => {
      const app = await ready();
      const file = (await app.upload("u_sales", picture("bad row"))).data;
      const rows = [row("u_anna", 8), row("u_ben", 8, { dispatch_card_id: "dc3" }), row("u_anna", 5), row("u_cara", 25), row("u_missing", 8)];
      const res = await app.post("u_sales", "/field_worksheets/paper-sheet", sheet(rows, { paper_file_id: file.id }));
      assert.equal(res.status, 422);
      assert.equal(res.json.message, "Nothing was saved. 4 of 5 rows need correcting.");
      assert.deepEqual(res.json.issues.map((i) => i.row), [2, 3, 4, 5]);
      assert.match(res.json.issues[0].message, /another client/);
      assert.equal(res.json.issues[1].code, "DUPLICATE_TIMESHEET", "the same worker twice on one sheet");
      assert.equal((await app.saved()).field_worksheets.length, 0);
      assert.equal((await app.post("u_sales2", "/field_worksheets/paper-sheet", sheet([row("u_anna", 8)]))).json.issues[0].message,
        "Sales may enter paper timesheets only for dispatches in their own portfolio.");
      assert.equal((await app.post("u_ops", "/field_worksheets/paper-sheet", sheet([row("u_anna", 8)]))).status, 403);
    });

    test("one sheet can cover two Job Cards: 3 hours and 4 hours stay separate", async () => {
      const app = await ready();
      const file = (await app.upload("u_sales", picture("two jobs"))).data;
      const res = await app.post("u_sales", "/field_worksheets/paper-sheet",
        sheet([row("u_anna", 3), row("u_anna", 4, { dispatch_card_id: "dc2" })], { paper_file_id: file.id, submit: true }));
      assert.deepEqual([res.data.count, res.data.hours], [2, 7]);
      assert.deepEqual((await app.saved()).field_worksheets.map((w) => [w.dispatch_card_id, w.hours]), [["dc1", 3], ["dc2", 4]]);
      assert.equal((await app.get("u_anna", `/paper-files/${file.id}`)).status, 200, "every row on this sheet is this worker's own");
    });

    test("the client sees the signed sheet, acknowledges, the Supervisor approves, and the photo is kept once", async () => {
      const app = await ready();
      const photo = picture("reviewed", 900);
      const file = (await app.upload("u_sales", photo)).data;
      assert.equal(file.size_bytes, photo.length, "larger than the normal 1 MB request limit once encoded");
      const saved = await app.post("u_sales", "/field_worksheets/paper-sheet", sheet([row("u_anna", 8), { ...row(undefined, 6), technician_id: undefined, worker_name: "Walk In" }], { paper_file_id: file.id, submit: true }));
      assert.equal(saved.status, 200, saved.json.message);
      const [id] = saved.data.worksheet_ids;

      const waiting = (await app.get("u_client", "/field_worksheets/mine/client")).data;
      assert.deepEqual(waiting.map((w) => [w.technician_name, w.hours]), [["anna", 8], ["Walk In", 6]]);
      assert.deepEqual(waiting[0].paper_evidence, {
        client_paper_reference: "Book 42 sheet 15", signatory_name_on_paper: "T. Example", signed_copy_url: `/api/paper-files/${file.id}`, mime_type: "image/png"
      });
      assert.ok((await app.get("u_client", waiting[0].paper_evidence.signed_copy_url)).bytes.equals(photo));
      assert.equal((await app.get("u_client2", "/field_worksheets/mine/client")).data.length, 0);

      assert.equal((await app.post("u_super", `/field_worksheets/${id}/review`, { decision: "approve" })).status, 400, "not before the client");
      const ack = await app.post("u_client", `/field_worksheets/${id}/client-acknowledge`, { signer_name: "client", signer_role: "Engineer", acknowledgement: true });
      assert.equal(ack.status, 200, ack.json.message);
      const approved = await app.post("u_super", `/field_worksheets/${id}/review`, { decision: "approve" });
      assert.equal(approved.data.status, "Supervisor_Approved", approved.json.message);

      const db = await app.saved();
      const content = photo.toString("base64");
      const text = JSON.stringify(db);
      if (app.box.pool) {
        assert.ok(!text.includes(content), "the saved record holds no file bytes");
        const { rows } = await app.box.pool.query("SELECT id, sha256, length(content) AS size FROM stored_files");
        assert.deepEqual(rows, [{ id: file.id, sha256: file.sha256, size: photo.length }]);
        // A restarted server reads the same file back.
        assert.ok((await app.box.reopen().readStoredFile(file.id)).equals(photo));
      } else {
        assert.equal(text.split(content).length - 1, 1, "the photo is kept once, not once per step");
      }
      assert.ok(db.audit_logs.some((a) => a.action === "PAPER_FILE_STORED" && a.new_values.sha256 === file.sha256));
    });

    // Agreed rule: the client supervisor's signature on the paper is the client's approval. ORAC's Supervisor still reviews.
    test("a signed crew sheet records the client's signature as approval and goes straight to the Supervisor", async () => {
      const app = await ready();
      const file = (await app.upload("u_sales", picture("signed by the client"))).data;
      const refusedWithoutPhoto = await app.post("u_sales", "/field_worksheets/paper-sheet", sheet([row("u_anna", 8)], { submit: true, confirm_client_signature: true }));
      assert.deepEqual([refusedWithoutPhoto.status, refusedWithoutPhoto.json.code], [422, "SIGNED_PAPER_REQUIRED"]);
      const refusedAsDraft = await app.post("u_sales", "/field_worksheets/paper-sheet", sheet([row("u_anna", 8)], { paper_file_id: file.id, confirm_client_signature: true }));
      assert.equal(refusedAsDraft.status, 422, "a draft is not an approval");
      assert.equal((await app.saved()).field_worksheets.length, 0);

      const saved = await app.post("u_sales", "/field_worksheets/paper-sheet", sheet([row("u_anna", 8), row("u_ben", 6)], { paper_file_id: file.id, submit: true, confirm_client_signature: true }));
      assert.equal(saved.status, 200, saved.json.message);
      const db = await app.saved();
      assert.deepEqual(db.field_worksheets.map((w) => [w.status, w.client_acknowledgement.source, w.client_acknowledgement.signer_name]),
        [["Client_Acknowledged", "signed_paper", "T. Example"], ["Client_Acknowledged", "signed_paper", "T. Example"]]);
      assert.equal(db.audit_logs.filter((entry) => entry.action === "WORKSHEET_SIGNED_PAPER_RECORDED").length, 2);
      const clientView = (await app.get("u_client", "/field_worksheets/mine/client")).data;
      assert.deepEqual(clientView.map((w) => w.status), ["Client_Acknowledged", "Client_Acknowledged"], "the client sees them as approved; nothing waits for a click");
      const approved = await app.post("u_super", `/field_worksheets/${saved.data.worksheet_ids[0]}/review`, { decision: "approve" });
      assert.equal(approved.data.status, "Supervisor_Approved", approved.json.message);
    });

    test("drafts saved before the paper is at hand are sent together once the sheet is attached", async () => {
      const app = await ready();
      assert.match((await app.post("u_sales", "/field_worksheets/paper-sheet", sheet([row("u_anna", 8)], { submit: true }))).json.issues[0].message, /sign-off is incomplete/);
      const saved = await app.post("u_sales", "/field_worksheets/paper-sheet", sheet([row("u_anna", 8), row("u_ben", 4)]));
      assert.equal(saved.data.status, "Draft");
      const ids = saved.data.worksheet_ids;
      const early = await app.post("u_sales", "/field_worksheets/paper-send", { ids });
      assert.deepEqual([early.status, early.json.issues.length], [422, 2]);
      assert.match(early.json.issues[0].message, /^anna, 2026-12-01: The worker's sign-off is incomplete/);

      const file = (await app.upload("u_sales", picture("later"))).data;
      assert.equal((await app.post("u_sales2", "/field_worksheets/paper-send", { ids, paper_file_id: file.id })).status, 422, "another Sales person's drafts");
      const other = (await app.upload("u_sales", picture("other client"), { dispatch_card_id: "dc3" })).data;
      assert.match((await app.post("u_sales", "/field_worksheets/paper-send", { ids, paper_file_id: other.id })).json.issues[0].message, /another client/);
      assert.ok((await app.saved()).field_worksheets.every((w) => w.status === "Draft" && !w.paper_file_id), "a refused send changes nothing");

      const sent = await app.post("u_sales", "/field_worksheets/paper-send", { ids, paper_file_id: file.id });
      assert.deepEqual([sent.status, sent.data.count, sent.data.hours], [200, 2, 12]);
      const db = await app.saved();
      assert.ok(db.field_worksheets.every((w) => w.status === "Submitted" && w.paper_file_id === file.id && w.submitted_by === "u_sales"));
      assert.equal((await app.post("u_sales", "/field_worksheets/paper-send", { ids, paper_file_id: file.id })).status, 422, "sending twice");
      // The client can already open the sheet; before sending there was nothing for the client to see.
      assert.equal((await app.get("u_client", `/paper-files/${file.id}`)).status, 200);
    });

    test("Sales records the client signature on paper before independent review", async () => {
      const app = await ready();
      const file = (await app.upload("u_sales", picture("signed"))).data;
      const saved = await app.post("u_sales", "/field_worksheets/paper-sheet", sheet([row("u_anna", 8)], { paper_file_id: file.id }));
      const ids = saved.data.worksheet_ids;
      const sent = await app.post("u_sales", "/field_worksheets/paper-send", { ids, confirm_client_signature: true });
      assert.equal(sent.status, 200, sent.json.message);
      const ws = (await app.saved()).field_worksheets.find(w => w.id === ids[0]);
      assert.deepEqual([ws.status, ws.client_acknowledgement.source, ws.client_acknowledgement.recorded_by], ["Client_Acknowledged", "signed_paper", "u_sales"]);
      assert.equal(ws.client_acknowledgement.acknowledged_by_user_id, undefined);
      assert.equal((await app.post("u_super2", "/field_worksheets/" + ids[0] + "/review", { decision: "approve" })).status, 403);
      assert.equal((await app.post("u_super", "/field_worksheets/" + ids[0] + "/review", { decision: "approve" })).data.status, "Supervisor_Approved");
    });

    test("a saved Timesheet refuses another worker, and a wrong paper draft can be removed and entered again", async () => {
      const app = await ready();
      const saved = await app.post("u_sales", "/field_worksheets/paper-sheet", sheet([row("u_anna", 8), { ...row(undefined, 6), technician_id: undefined, worker_name: "Walk In" }]));
      const [anna, walkIn] = saved.data.worksheet_ids;
      const swap = await app.patch("u_sales", `/field_worksheets/${anna}`, { technician_id: "u_ben", outcomes: "Changed" });
      assert.deepEqual([swap.status, swap.json.code], [409, "WORKER_CANNOT_CHANGE"]);
      assert.match(swap.json.message, /Nothing was saved\. Remove this draft/);
      assert.equal((await app.patch("u_sales", `/field_worksheets/${walkIn}`, { worker_name: "Someone Else" })).status, 409);
      assert.equal((await app.patch("u_sales", `/field_worksheets/${walkIn}`, { worker_type: "technician" })).status, 409);
      assert.equal((await app.patch("u_sales", `/field_worksheets/${anna}`, { technician_id: "u_anna", worker_name: "anna", outcomes: "Same worker" })).status, 200);
      assert.deepEqual((await app.saved()).field_worksheets.map((w) => [w.worker_name, w.outcomes]), [["anna", "Same worker"], ["Walk In", ""]]);

      assert.equal((await app.post("u_sales2", `/field_worksheets/${anna}/remove-paper-draft`)).status, 404, "another person's draft");
      assert.equal((await app.post("u_client", `/field_worksheets/${anna}/remove-paper-draft`)).status, 403);
      assert.equal((await app.post("u_sales", `/field_worksheets/${anna}/remove-paper-draft`)).status, 200);
      assert.equal((await app.post("u_sales", `/field_worksheets/${anna}/remove-paper-draft`)).status, 404, "already removed");
      const db = await app.saved();
      assert.deepEqual(db.field_worksheets.map((w) => w.id), [walkIn]);
      const audit = db.audit_logs.find((a) => a.action === "PAPER_DRAFT_REMOVED");
      assert.deepEqual([audit.entity_id, audit.old_values.worker_name, audit.old_values.hours], [anna, "anna", 8], "the audit trail keeps what was removed");
      assert.equal((await app.post("u_sales", "/field_worksheets/paper-sheet", sheet([row("u_ben", 8)]))).status, 200, "entered again for the right worker");

      const file = (await app.upload("u_sales", picture("sent"))).data;
      await app.post("u_sales", "/field_worksheets/paper-send", { ids: [walkIn], paper_file_id: file.id });
      assert.equal((await app.post("u_sales", `/field_worksheets/${walkIn}/remove-paper-draft`)).json.code, "PAPER_DRAFT_SENT");
    });

    test("a single entry sends its photo inside the request: it is stored once, and a replaced photo is kept", async () => {
      const app = await ready();
      const signed = { signatures: { employee: { name: "anna", date: "2026-12-01", method: "paper_scan" } } };
      const entry = (over) => ({
        source: "paper_entry", client_paper_reference: "Book 1", signatory_name_on_paper: "T. Example", activity: "Work", work_date: "2026-12-01",
        hours_breakdown: { normal: 8, ot_15: 0, ot_20: 0 }, ...signed, ...over
      });
      const one = picture("first photo"), two = picture("second photo");
      const a = (await app.post("u_sales", "/dispatch_cards/dc1/worksheets", entry({ technician_id: "u_anna", signed_copy_image: dataUrl(one) }))).data;
      const b = (await app.post("u_super", "/dispatch_cards/dc1/worksheets", entry({ technician_id: "u_ben", signed_copy_image: dataUrl(one) })));
      assert.equal(b.status, 200, `the assigned Supervisor can enter paper for the crew: ${b.json.message}`);
      assert.equal(b.data.technician_id, "u_ben");
      assert.equal(a.signed_copy_image, `/api/paper-files/${a.paper_file_id}`);
      const changed = (await app.patch("u_sales", `/field_worksheets/${a.id}`, { signed_copy_image: dataUrl(two) })).data;
      assert.notEqual(changed.paper_file_id, a.paper_file_id);
      assert.ok((await app.get("u_sales", changed.signed_copy_image)).bytes.equals(two));
      assert.ok((await app.get("u_sales", a.signed_copy_image)).bytes.equals(one), "the first photo can still be checked");
      const same = (await app.patch("u_sales", `/field_worksheets/${a.id}`, { outcomes: "Done" })).data;
      assert.equal(same.paper_file_id, changed.paper_file_id);
      assert.equal((await app.post("u_super", `/field_worksheets/${b.data.id}/submit`, {})).data.status, "Submitted");
    });

    test("unreadable, oversized and out-of-scope files are refused", async () => {
      const app = await ready();
      assert.match((await app.upload("u_sales", Buffer.from("not a picture"))).json.message, /could not be read/);
      assert.match((await app.upload("u_sales", picture("x"), { content: "data:text/html;base64,PGI+" })).json.message, /JPG, PNG or WEBP picture, or a PDF/);
      assert.match((await app.upload("u_sales", picture("big", 5 * 1024))).json.message, /larger than 5 MB/);
      assert.equal((await app.upload("u_sales2", picture("x"))).status, 403);
      assert.equal((await app.upload("u_anna", picture("x"))).status, 403);
      const pdf = await app.upload("u_sales", PNG, { content: dataUrl(Buffer.from("%PDF-1.4 fictional %%EOF"), "application/pdf"), filename: "../../scan.pdf" });
      assert.deepEqual([pdf.status, pdf.data.mime_type, pdf.data.filename.includes("/")], [200, "application/pdf", false]);
      const repeat = [await app.upload("u_sales", picture("same")), await app.upload("u_sales", picture("same"))];
      assert.equal(repeat[0].data.id, repeat[1].data.id, "the same photo is stored once");
    });

    // The signed copy stands in for the worker's signature, so every way of sending one has the same check, and a
    // refusal leaves nothing behind: no Timesheet, no file, no audit entry, no notice, and no change to what was there.
    test("a fake, broken or oversized signed paper is refused on every path and leaves nothing behind", async (t) => {
      // New Daily Time Sheets are closed by default. They are opened here so their check is covered too.
      const switchWas = process.env.LEGACY_TIMESHEET_FORM_CREATION;
      process.env.LEGACY_TIMESHEET_FORM_CREATION = "enabled";
      t.after(() => { if (switchWas === undefined) delete process.env.LEGACY_TIMESHEET_FORM_CREATION; else process.env.LEGACY_TIMESHEET_FORM_CREATION = switchWas; });
      const app = await ready();
      const signed = { signatures: { employee: { name: "anna", date: "2026-12-01", method: "paper_scan" } } };
      const entry = (over) => ({
        source: "paper_entry", client_paper_reference: "Book 9", signatory_name_on_paper: "T. Example", activity: "Work", work_date: "2026-12-01", technician_id: "u_anna",
        hours_breakdown: { normal: 8, ot_15: 0, ot_20: 0 }, ...signed, ...over
      });
      const daily = (over) => ({ name_on_form: "Anna", technician_id: "u_anna", source: "paper_entry", client_paper_reference: "Book 9", signatory_name_on_paper: "T. Example", ...over });
      const kept = (await app.post("u_sales", "/dispatch_cards/dc1/worksheets", entry({ work_date: "2026-11-30", signed_copy_image: dataUrl(picture("good")) }))).data;
      const keptDaily = (await app.post("u_sales", "/daily_timesheets", daily({ signed_copy_image: dataUrl(PNG) }))).data;
      assert.ok(kept.paper_file_id && keptDaily.id);
      const state = async () => {
        const { field_worksheets, daily_timesheets, paper_files, audit_logs, notifications } = await app.saved();
        const files = app.box.pool ? (await app.box.pool.query("SELECT id, sha256 FROM stored_files ORDER BY id")).rows : null;
        return JSON.stringify({ field_worksheets, daily_timesheets, paper_files, audit_logs, notifications, files });
      };
      const before = await state();

      const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
      const bad = {
        "text called a JPEG": dataUrl(Buffer.from("this is not a picture"), "image/jpeg"),
        "forged PNG markers": dataUrl(Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), Buffer.from("xxxxIHDRnot-an-image-IEND")])),
        "a JPEG cut off before its end": dataUrl(jpeg, "image/jpeg"),
        "a PNG cut off after its header": dataUrl(PNG.subarray(0, 40)),
        "a PNG called a JPEG": dataUrl(PNG, "image/jpeg"),
        "a web page called a PDF": dataUrl(Buffer.from("<html>%PDF-1.4 %%EOF</html>"), "application/pdf"),
        "a PDF cut off before its end": dataUrl(Buffer.from("%PDF-1.4 fictional"), "application/pdf"),
        "a WEBP shorter than it says": dataUrl(Buffer.from("RIFF\xff\xff\x00\x00WEBPVP8 ....", "latin1"), "image/webp"),
        "characters that are not base64": `${dataUrl(PNG).slice(0, 60)}**${dataUrl(PNG).slice(62)}`,
        "a missing last character": dataUrl(PNG).slice(0, -1),
        "a type that is not allowed": "data:text/html;base64,PGI+",
        "a picture with no encoding": "data:image/png,hello",
        "plain words": "signed",
        "a link to another stored file": "/api/paper-files/pfile_other"
      };
      const refused = async (label, res, code = "PAPER_FILE_INVALID") => {
        assert.equal(res.status, 400, `${label}: ${res.status} ${JSON.stringify(res.json)}`);
        if (code) assert.equal(res.json.code, code, label);
      };
      for (const [what, value] of Object.entries(bad)) {
        await refused(`upload, ${what}`, await app.upload("u_sales", PNG, { content: value }));
        await refused(`new Timesheet, ${what}`, await app.post("u_sales", "/dispatch_cards/dc1/worksheets", entry({ signed_copy_image: value, submit: true })));
        await refused(`old-style Timesheet, ${what}`, await app.post("u_anna", "/dispatch_cards/dc1/worksheets", { activity: "Work", hours: 8, work_date: "2026-12-01", signed_copy_image: value }));
        await refused(`edited Timesheet, ${what}`, await app.patch("u_sales", `/field_worksheets/${kept.id}`, { outcomes: "Changed", signed_copy_image: value }));
        await refused(`new Daily Time Sheet, ${what}`, await app.post("u_sales", "/daily_timesheets", daily({ signed_copy_image: value })));
        await refused(`edited Daily Time Sheet, ${what}`, await app.patch("u_sales", `/daily_timesheets/${keptDaily.id}`, { category: "Changed", signed_copy_image: value }));
      }
      // A picture or a stored-file link cannot come in through the fields meant for text.
      for (const scan_reference of [dataUrl(PNG), "/api/paper-files/pfile_other"]) {
        await refused("scan reference, new", await app.post("u_sales", "/dispatch_cards/dc1/worksheets", entry({ scan_reference, submit: true })), "PAPER_ENTRY_INVALID");
        await refused("scan reference, edited", await app.patch("u_sales", `/field_worksheets/${kept.id}`, { scan_reference }), "PAPER_ENTRY_INVALID");
        await refused("scan reference, Daily Time Sheet", await app.post("u_sales", "/daily_timesheets", daily({ scan_reference })), "PAPER_ENTRY_INVALID");
      }
      await refused("evidence list", await app.post("u_sales", "/dispatch_cards/dc1/worksheets", entry({ evidence_files: [dataUrl(PNG)] })), null);

      // Size: one byte over 5 MiB is refused with a reason, and anything past the request limits is stopped before it is read.
      const exactly = (bytes) => Buffer.concat([PNG, Buffer.alloc(bytes - PNG.length, 1)]);
      await refused("one byte over 5 MiB", await app.upload("u_sales", exactly(5 * 1024 * 1024 + 1)));
      assert.equal((await app.upload("u_sales", exactly(6.5 * 1024 * 1024))).status, 413);
      assert.equal((await app.post("u_sales", "/dispatch_cards/dc1/worksheets", entry({ signed_copy_image: dataUrl(exactly(900 * 1024)) }))).status, 413, "a form stays within 1 MiB");
      assert.equal((await app.patch("u_sales", `/field_worksheets/${kept.id}`, { signed_copy_image: dataUrl(exactly(900 * 1024)) })).status, 413);
      assert.equal(await state(), before, "nothing was saved, stored, recorded or changed");

      // The largest allowed file still fits inside the upload request, and the largest photo a form sends fits inside its own.
      const largest = await app.upload("u_sales", exactly(5 * 1024 * 1024));
      assert.deepEqual([largest.status, largest.data?.size_bytes], [200, 5 * 1024 * 1024], largest.json.message);
      const inForm = await app.post("u_sales", "/dispatch_cards/dc1/worksheets", entry({ signed_copy_image: dataUrl(exactly(700 * 1024)) }));
      assert.equal(inForm.status, 200, inForm.json.message);
      // A form that sends the same copy back, or takes it off, still works.
      const same = await app.patch("u_sales", `/field_worksheets/${kept.id}`, { outcomes: "Done", signed_copy_image: kept.signed_copy_image });
      assert.deepEqual([same.status, same.data.paper_file_id], [200, kept.paper_file_id]);
      const removed = await app.patch("u_sales", `/field_worksheets/${kept.id}`, { signed_copy_image: "" });
      assert.deepEqual([removed.status, removed.data.paper_file_id, removed.data.signed_copy_image], [200, undefined, null]);
    });
  });
}

test("audit snapshots keep a fingerprint of an embedded picture, and the picture itself only when it was replaced", () => {
  const photo = dataUrl(picture("audit", 8)), next = dataUrl(picture("next", 8));
  const store = createJsonStore(":memory:");
  const record = (before, after) => { const db = { audit_logs: [], users: [] }; store.audit(db, { id: "u" }, "daily_timesheet", "d1", "X", before, after); return db.audit_logs[0]; };
  const kept = record({ id: "d1", signed_copy_image: photo }, { id: "d1", signed_copy_image: photo, status: "Submitted" });
  assert.match(kept.old_values.signed_copy_image, /^\[file sha256:[0-9a-f]{64}, \d+ characters\]$/);
  assert.equal(kept.old_values.signed_copy_image, kept.new_values.signed_copy_image);
  assert.equal(record({ signed_copy_image: photo }, { signed_copy_image: next }).old_values.signed_copy_image, photo);
  assert.equal(record({ signed_copy_image: photo }, null).old_values.signed_copy_image, photo);
  assert.notEqual(record({ signed_copy_image: photo }, { status: "Draft" }).old_values.signed_copy_image, photo);
  const plain = { id: "x", signature: "data:image/png;base64,AAAA" };
  assert.equal(withoutEmbeddedFiles(plain), plain, "small values and ordinary records are untouched");
});
