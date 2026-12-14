// Six-digit Staff ID (Brian, 14 Dec 2026): 2-digit Harare issue year + 4-digit sequence. First 2026 ID 260001,
// worker 100 is 260100, the sequence restarts each year (proposed default), legacy ORW- references keep working,
// allocation is safe for simultaneous onboarding and for retried saves, and the existing-staff numbering is
// previewed read-only. Fictional data only.
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allocateStaffNumber, assignStaffId, backfillStaffIds, previewStaffNumbering, staffNumberYear, normalizeTypedStaffId,
  WORKER_REF_RE, STAFF_NUMBER_RE, isValidWorkerRef } from "../src/workerRef.js";
import { getStaffIdNumberingPreview, createUser } from "../src/controllers/adminController.js";
import { createStore } from "../src/store.js";
import { persistenceMiddleware } from "../src/persistenceMiddleware.js";
import { validate } from "../src/middleware/validate.js";
import { AdminCreateUserSchema } from "../src/schemas.js";

const IN_2026 = Date.parse("2026-12-14T08:00:00.000Z");

test("format: 260001 is the first 2026 Staff ID and worker 100 is 260100; legacy ORW- still valid", () => {
  const db = { users: [] };
  const issued = [];
  for (let i = 0; i < 100; i += 1) {
    const user = { id: `t${i}`, role: "Technician" };
    db.users.push(user);
    issued.push(assignStaffId(db, user, { nowMs: IN_2026 }));
  }
  assert.equal(issued[0], "260001");
  assert.equal(issued[99], "260100");
  assert.equal(new Set(issued).size, 100);
  for (const ref of issued) assert.match(ref, WORKER_REF_RE);
  assert.deepEqual(db.staff_number_sequences, { 26: 100 });
  for (const ok of ["260001", "269999", "ORW-ABCDEF"]) assert.equal(isValidWorkerRef(ok), true, ok);
  for (const bad of ["260000", "26001", "2600001", "ORW-ABCDEI", "orw-abcdef", "26 0001", ""]) assert.equal(isValidWorkerRef(bad), false, bad);
  assert.equal(STAFF_NUMBER_RE.test("ORW-ABCDEF"), false);
});

test("the year is the Africa/Harare issue year, and the sequence restarts each year (proposed default)", () => {
  assert.equal(staffNumberYear(Date.parse("2026-12-31T21:59:00.000Z")), "26", "23:59 on 31 Dec in Harare");
  assert.equal(staffNumberYear(Date.parse("2026-12-31T22:00:00.000Z")), "27", "00:00 on 1 Jan in Harare, still 31 Dec in UTC");
  const db = { users: [{ id: "a", role: "Technician", worker_ref: "260417" }] };
  assert.equal(allocateStaffNumber(db, Date.parse("2026-12-31T21:59:00.000Z")), "260418");
  assert.equal(allocateStaffNumber(db, Date.parse("2027-01-01T06:00:00.000Z")), "270001");
  assert.deepEqual(db.staff_number_sequences, { 26: 418, 27: 1 });
});

test("a number is never reused: removed users, retired references, kept aliases and the persisted counter all count", () => {
  const db = { users: [{ id: "a", role: "Technician", worker_ref: "260001" }, { id: "b", role: "Technician", worker_ref: "ORW-OLD001", previous_worker_refs: ["260002"] }],
    retired_worker_refs: ["260003"] };
  assert.equal(allocateStaffNumber(db, IN_2026), "260004");
  db.users = db.users.filter((user) => user.id !== "a"); // a record removed later
  assert.equal(allocateStaffNumber(db, IN_2026), "260005", "the counter remembers 260004 even though nobody holds it now");
  const restored = { users: [{ id: "x", role: "Technician", worker_ref: "260050" }], staff_number_sequences: { 26: 7 } };
  assert.equal(allocateStaffNumber(restored, IN_2026), "260051", "the highest number present wins over an older counter");
});

test("retry safety: a retried assignment returns the same Staff ID, and an existing reference is never replaced", () => {
  const db = { users: [{ id: "t1", role: "Technician" }, { id: "t2", role: "Technician", worker_ref: "ORW-KEEPME" }, { id: "cv", role: "Client Viewer" }] };
  const first = assignStaffId(db, db.users[0], { nowMs: IN_2026 });
  assert.equal(assignStaffId(db, db.users[0], { nowMs: IN_2026 }), first);
  assert.equal(assignStaffId(db, db.users[1], { nowMs: IN_2026 }), "ORW-KEEPME");
  assert.equal(assignStaffId(db, db.users[2], { nowMs: IN_2026 }), null);
  assert.deepEqual(db.staff_number_sequences, { 26: 1 }, "no number is consumed by a retry or an ineligible account");
});

test("the year range is bounded: past 9999 the allocator refuses clearly instead of overflowing", () => {
  const db = { users: [], staff_number_sequences: { 26: 9999 } };
  assert.throws(() => allocateStaffNumber(db, IN_2026), (error) => error.code === "STAFF_ID_RANGE_EXHAUSTED" && error.status === 409);
  assert.deepEqual(db.staff_number_sequences, { 26: 9999 }, "a refused allocation changes nothing");
});

test("typed Staff ID input is normalised the way a Supervisor might type it", () => {
  for (const [raw, want] of [["260001", "260001"], [" 260 001 ", "260001"], ["26-0001", "260001"], ["orw-abcdef", "ORW-ABCDEF"], ["ORW ABCDEF", "ORW-ABCDEF"],
    ["2600011", ""], ["abc", ""], [null, ""], ["", ""]]) assert.equal(normalizeTypedStaffId(raw), want, String(raw));
});

test("numbering preview is read-only, stable, and shows keep / assign / renumber-with-reissue without personal fields", () => {
  const db = {
    users: [
      { id: "u_new", name: "Fictional New Starter", role: "Technician", is_active: true, created_at: "2026-03-01T00:00:00.000Z", email: "new@example.invalid", national_id: "FICT-NID-9" },
      { id: "u_legacy", name: "Fictional Legacy Fitter", role: "Technician", is_active: true, worker_ref: "ORW-ABCDEF", created_at: "2026-01-05T00:00:00.000Z", phone_number: "+000-0000-0009" },
      { id: "u_kept", name: "Fictional Numbered Rigger", role: "Supervisor", is_active: true, worker_ref: "260001", created_at: "2026-02-01T00:00:00.000Z" },
      { id: "u_gone", name: "Fictional Former Welder", role: "Technician", is_active: false, worker_ref: "ORW-GHJKMN", created_at: "2025-11-01T00:00:00.000Z" },
      { id: "u_client", name: "Fictional Client Viewer", role: "Client Viewer", is_active: true }
    ],
    staff_id_card_assets: [{ user_id: "u_legacy", issued: { code: "SID1-00000000000000000000" } }],
    retired_worker_refs: ["260002"]
  };
  const before = JSON.stringify(db);
  const preview = previewStaffNumbering(db, { nowMs: IN_2026 });
  assert.equal(JSON.stringify(db), before, "nothing written, not even the counter");
  assert.equal(preview.read_only, true);
  assert.deepEqual(preview.rows.map((row) => [row.name, row.current_staff_id, row.proposed_staff_id, row.action, row.card_issued]), [
    ["Fictional Legacy Fitter", "ORW-ABCDEF", "260003", "renumber_reissue", true],
    ["Fictional Numbered Rigger", "260001", "260001", "keep", false],
    ["Fictional New Starter", null, "260004", "assign", false],
    ["Fictional Former Welder", "ORW-GHJKMN", "260005", "renumber_reissue", false]
  ]);
  assert.deepEqual(preview.totals, { eligible: 4, keep: 1, assign: 1, renumber_reissue: 2, cards_to_reissue: 1 });
  assert.doesNotMatch(JSON.stringify(preview), /example\.invalid|FICT-NID|0000-0009|Client Viewer/);
  assert.deepEqual(previewStaffNumbering(db, { nowMs: IN_2026 }).rows, preview.rows, "the same order every run");
  const backfill = { users: JSON.parse(JSON.stringify(db.users)), retired_worker_refs: ["260002"] };
  backfillStaffIds(backfill, { nowMs: IN_2026 });
  assert.equal(backfill.users.find((user) => user.id === "u_legacy").worker_ref, "ORW-ABCDEF", "the backfill never renumbers an existing card");
});

test("numbering preview endpoint: Admin only, GET, no-store", () => {
  const db = { users: [{ id: "u_admin", role: "Admin", is_active: true }, { id: "u_ops", role: "Operations", is_active: true }, { id: "t", role: "Technician", is_active: true }] };
  const res = () => ({ headers: {}, set(k, v) { this.headers[k] = v; return this; }, json(b) { this.body = b; return this; } });
  const ok = res();
  getStaffIdNumberingPreview({ db, user: { id: "u_admin" } }, ok);
  assert.deepEqual([ok.body.data.read_only, ok.body.data.totals.assign, ok.headers["Cache-Control"]], [true, 3, "no-store"], "Admin, Operations and Technician are all employee roles");
  assert.throws(() => getStaffIdNumberingPreview({ db, user: { id: "u_ops" } }, res()), (error) => error.status === 403);
  assert.equal(db.staff_number_sequences, undefined);
  const routes = readFileSync(new URL("../src/modules/admin/routes.js", import.meta.url), "utf8");
  assert.match(routes, /adminRouter\.get\("\/admin\/staff-id\/numbering-preview", getStaffIdNumberingPreview\)/);
});

test("over HTTP with the real store lock: 12 simultaneous onboardings get 12 distinct consecutive numbers; a failed save is retried with the same number", async () => {
  const dir = mkdtempSync(join(tmpdir(), "staff-number-"));
  const file = join(dir, "db.json");
  writeFileSync(file, JSON.stringify({ users: [{ id: "u_admin", name: "Fictional Admin", role: "Admin", is_active: true }], audit_logs: [] }));
  const store = createStore(file);
  const app = express();
  app.use(express.json());
  app.use(persistenceMiddleware(store));
  app.use((req, _res, next) => { req.user = { id: "u_admin", role: "Admin", is_active: true }; next(); });
  app.post("/admin/users", validate(AdminCreateUserSchema), createUser);
  // Stand-in for a save that fails after the number was allocated (e.g. a later validation error or lost connection).
  app.post("/test/onboard-then-fail", (req, res) => {
    const user = { id: "u_fail", name: "Fictional Retry", role: "Technician", is_active: true };
    req.db.users.push(user);
    assignStaffId(req.db, user);
    res.status(500).json({ success: false, attempted: user.worker_ref });
  });
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ success: false, message: err.message }));
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body) => { const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  try {
    const year = staffNumberYear(Date.now());
    const created = await Promise.all(Array.from({ length: 12 }, (_, i) => post("/admin/users",
      { name: `Fictional Onboard ${i}`, email: `onboard${i}@example.invalid`, role: "Technician", password: "fictional-pass-123" })));
    const refs = created.map((r) => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.data.worker_ref; }).sort();
    assert.deepEqual(refs, Array.from({ length: 12 }, (_, i) => `${year}${String(i + 1).padStart(4, "0")}`));
    const disk = () => JSON.parse(readFileSync(file, "utf8"));
    assert.equal(disk().staff_number_sequences[year], 12);

    const failed = await post("/test/onboard-then-fail", {});
    assert.deepEqual([failed.status, failed.body.attempted], [500, `${year}0013`]);
    assert.equal(disk().staff_number_sequences[year], 12, "a failed save is not written, so the number is not burnt");
    const retried = await post("/admin/users", { name: "Fictional Retry", email: "retry@example.invalid", role: "Technician", password: "fictional-pass-123" });
    assert.equal(retried.body.data.worker_ref, `${year}0013`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});
