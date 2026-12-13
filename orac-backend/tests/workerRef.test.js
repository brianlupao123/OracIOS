// Stable worker display reference, plus the Staff ID onboarding extension. Fictional data only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { newWorkerRef, assignWorkerRef, assignStaffId, isStaffIdEligible, backfillWorkerRefs, findDuplicateWorkerRefs, STAFF_ID_ROLES, WORKER_REF_RE } from "../src/workerRef.js";
import { toPublicUser } from "../src/accountTokens.js";
import { createUser, updateUser, getStaffIdDuplicates } from "../src/controllers/adminController.js";
import { approveAccessRequest } from "../src/controllers/accessRequestsController.js";

test("format: ORW- plus 6 Crockford base32 characters", () => {
  for (let i = 0; i < 500; i += 1) assert.match(newWorkerRef(), WORKER_REF_RE);
});

test("assignWorkerRef (migration/backfill path) stays Technician-only; existing references never change", () => {
  const db = { users: [{ id: "u1", role: "Technician" }, { id: "u2", role: "Sales" }, { id: "u3", role: "Supervisor" }, { id: "u4", role: "Technician", worker_ref: "ORW-ABCDEF" }] };
  assert.match(assignWorkerRef(db, db.users[0]), WORKER_REF_RE);
  assert.equal(assignWorkerRef(db, db.users[1]), null);
  assert.equal(assignWorkerRef(db, db.users[2]), null, "Supervisor is not part of the historical Technician-only backfill");
  assert.equal(db.users[1].worker_ref, undefined);
  assert.equal(assignWorkerRef(db, db.users[3]), "ORW-ABCDEF");
});

test("collisions are skipped, including inactive and retired references", () => {
  const seq = [Buffer.from([0, 0, 0, 0, 0, 0]), Buffer.from([1, 1, 1, 1, 1, 1]), Buffer.from([2, 2, 2, 2, 2, 2])];
  let i = 0; const random = () => seq[i++];
  const db = { users: [{ id: "old", role: "Technician", is_active: false, worker_ref: "ORW-000000" }, { id: "new", role: "Technician" }], retired_worker_refs: ["ORW-111111"] };
  assert.equal(assignWorkerRef(db, db.users[1], random), "ORW-222222");
});

test("backfill is idempotent and reports counts without names", () => {
  const db = { users: [{ id: "a", role: "Technician", name: "Demo A", national_id: "FICT-1" }, { id: "b", role: "Technician", worker_ref: "ORW-ZZZZZZ" }, { id: "c", role: "Admin" }] };
  const first = backfillWorkerRefs(db);
  assert.deepEqual(first, { technicians: 2, already_had: 1, assigned: 1 });
  assert.doesNotMatch(JSON.stringify(first), /Demo A|FICT-1/);
  assert.deepEqual(backfillWorkerRefs(db), { technicians: 2, already_had: 2, assigned: 0 });
  assert.doesNotMatch(JSON.stringify(first), /user_id|worker_ref|ORW-/);
});

test("worker_ref is a public field; payroll and identity fields are not", () => {
  const out = toPublicUser({ id: "u", name: "Demo", role: "Technician", worker_ref: "ORW-ABCDEF", employee_code: "E1", national_id: "FICT", bank_account: "1" });
  assert.equal(out.worker_ref, "ORW-ABCDEF");
  assert.equal(out.employee_code, undefined); assert.equal(out.national_id, undefined); assert.equal(out.bank_account, undefined);
});

// ── Staff ID onboarding extension: eligibility is driven by the staff record, not a role array ──

test("isStaffIdEligible (fourth pass): every approved employee role is eligible; Client Viewer, the one customer portal role, is the only exclusion", () => {
  for (const role of ["Admin", "Management", "Sales", "Finance", "Operations", "Technician", "Supervisor", "Procurement & Stores", "Fleet & Facilities", "HSE & Quality", "Human Resources"]) {
    assert.equal(isStaffIdEligible({ role }), true, role);
  }
  assert.equal(isStaffIdEligible({ role: "Client Viewer" }), false);
  assert.equal(isStaffIdEligible(null), false);
});

test("isStaffIdEligible: a login-less artisan profile (no role, no email, a valid worker_type) is eligible too", () => {
  // This is the ORAC staff-without-a-login shape from technicianProfiles.js: a Technician Registry
  // entry with no email/password_hash, kept in db.users purely as a selectable timesheet profile.
  assert.equal(isStaffIdEligible({ role: null, worker_type: "contractor" }), true);
  assert.equal(isStaffIdEligible({ worker_type: "permanent" }), true);
  // An invalid/missing worker_type on a roleless record is not a recognised artisan profile.
  assert.equal(isStaffIdEligible({ role: null, worker_type: "casual" }), false);
  assert.equal(isStaffIdEligible({ role: null }), false);
  // A Client Viewer is never eligible even if a worker_type were ever set on one by mistake.
  assert.equal(isStaffIdEligible({ role: "Client Viewer", worker_type: "contractor" }), false);
});

test("STAFF_ID_ROLES documents the named roles this patch covers (used by the report/tests only, not for gating)", () => {
  assert.deepEqual([...STAFF_ID_ROLES].sort(), ["Supervisor", "Technician"]);
});

test("assignStaffId issues to any approved employee role, is a no-op for a customer portal account, and never overwrites an existing reference", () => {
  const db = { users: [
    { id: "t1", role: "Technician" },
    { id: "s1", role: "Supervisor" },
    { id: "f1", role: "Finance" },
    { id: "cv1", role: "Client Viewer" },
    { id: "t2", role: "Technician", worker_ref: "ORW-KEEPME" }
  ] };
  const techRef = assignStaffId(db, db.users[0]);
  const supRef = assignStaffId(db, db.users[1]);
  const financeRef = assignStaffId(db, db.users[2]);
  assert.match(techRef, WORKER_REF_RE);
  assert.match(supRef, WORKER_REF_RE);
  assert.match(financeRef, WORKER_REF_RE);
  assert.notEqual(techRef, supRef, "two independently-issued references must not collide");
  assert.notEqual(techRef, financeRef);
  assert.equal(assignStaffId(db, db.users[3]), null, "a customer portal account (Client Viewer) is never eligible");
  assert.equal(db.users[3].worker_ref, undefined);
  assert.equal(assignStaffId(db, db.users[4]), "ORW-KEEPME", "an existing reference is returned unchanged, never reassigned");
});

test("assignStaffId is idempotent: a retry for the same user returns the same reference", () => {
  const db = { users: [{ id: "t1", role: "Technician" }] };
  const first = assignStaffId(db, db.users[0]);
  const second = assignStaffId(db, db.users[0]);
  const third = assignStaffId(db, db.users[0]);
  assert.equal(first, second);
  assert.equal(second, third);
});

test("findDuplicateWorkerRefs flags pre-existing collisions without changing anything", () => {
  const db = { users: [
    { id: "a", role: "Technician", worker_ref: "ORW-SAME01" },
    { id: "b", role: "Supervisor", worker_ref: "ORW-SAME01" },
    { id: "c", role: "Technician", worker_ref: "ORW-UNIQUE" }
  ] };
  assert.deepEqual(findDuplicateWorkerRefs(db), { "ORW-SAME01": ["a", "b"] });
  // A fresh issuance must not land on a value already in use, even one that is itself duplicated.
  const fresh = { role: "Technician" };
  const newRef = assignStaffId(db, fresh);
  assert.notEqual(newRef, "ORW-SAME01");
  assert.notEqual(newRef, "ORW-UNIQUE");
});

test("admin createUser assigns a Staff ID to a new Technician, Supervisor and any other employee role, not to a Client Viewer portal account", () => {
  let n = 0;
  const db = { users: [{ id: "u-admin", role: "Admin", is_active: true }], audit_logs: [], clients: [{ id: "c1", name: "Fictional Client" }] };
  const store = { id: (p) => `${p}-${++n}`, audit: () => {} };
  const res = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
  const r1 = res(); createUser({ user: { id: "u-admin" }, db, store, body: { name: "Demo Tech", email: "t@example.invalid", role: "Technician", password: "fictional-pass-123" } }, r1);
  assert.match(r1.body.data.worker_ref, WORKER_REF_RE);
  const r2 = res(); createUser({ user: { id: "u-admin" }, db, store, body: { name: "Demo Supervisor", email: "sup@example.invalid", role: "Supervisor", password: "fictional-pass-123" } }, r2);
  assert.match(r2.body.data.worker_ref, WORKER_REF_RE);
  assert.notEqual(r1.body.data.worker_ref, r2.body.data.worker_ref);
  const r3 = res(); createUser({ user: { id: "u-admin" }, db, store, body: { name: "Demo Sales", email: "s@example.invalid", role: "Sales", password: "fictional-pass-123" } }, r3);
  assert.match(r3.body.data.worker_ref, WORKER_REF_RE, "every approved employee role is eligible as of the fourth pass");
  const r4 = res(); createUser({ user: { id: "u-admin" }, db, store, body: { name: "Demo Client", email: "cv@example.invalid", role: "Client Viewer", client_id: "c1", password: "fictional-pass-123" } }, r4);
  assert.equal(r4.body.data.worker_ref, undefined, "the customer portal role stays excluded");
});

test("admin updateUser assigns a Staff ID on promotion into a staff-id role, and leaves it alone on a later retry", () => {
  let n = 0;
  const db = { users: [
    { id: "u-admin", role: "Admin", is_active: true },
    { id: "u-target", role: "Finance", is_active: true, email: "target@example.invalid" }
  ], audit_logs: [], clients: [] };
  const store = { id: (p) => `${p}-${++n}`, audit: () => {} };
  const res = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
  const r1 = res(); updateUser({ user: { id: "u-admin" }, db, store, params: { id: "u-target" }, body: { role: "Supervisor" } }, r1);
  assert.match(r1.body.data.worker_ref, WORKER_REF_RE);
  const assigned = r1.body.data.worker_ref;
  const r2 = res(); updateUser({ user: { id: "u-admin" }, db, store, params: { id: "u-target" }, body: { name: "Renamed" } }, r2);
  assert.equal(r2.body.data.worker_ref, assigned, "a later unrelated edit must not reassign the reference");
});

// ── Legacy employee_code and the new Staff ID coexist, across retries and role changes ──

test("a Technician's legacy employee_code and new Staff ID both survive retries and an unrelated edit", () => {
  let n = 0;
  const db = { users: [{ id: "u-admin", role: "Admin", is_active: true }], audit_logs: [], clients: [] };
  const store = { id: (p) => `${p}-${++n}`, audit: () => {} };
  const res = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });

  const r1 = res();
  createUser({ user: { id: "u-admin" }, db, store, body: { name: "Demo Tech", email: "legacy-tech@example.invalid", role: "Technician", password: "fictional-pass-123", employee_code: "EMP-LEGACY-1" } }, r1);
  assert.equal(r1.body.data.employee_code, "EMP-LEGACY-1");
  assert.match(r1.body.data.worker_ref, WORKER_REF_RE);
  const techId = r1.body.data.id;
  const staffId = r1.body.data.worker_ref;

  // Retry: an unrelated field edit must not disturb either field.
  const r2 = res();
  updateUser({ user: { id: "u-admin" }, db, store, params: { id: techId }, body: { name: "Demo Tech Renamed" } }, r2);
  assert.equal(r2.body.data.employee_code, "EMP-LEGACY-1", "legacy employee_code survives a retry");
  assert.equal(r2.body.data.worker_ref, staffId, "Staff ID survives a retry");

  // A role change that stays within Technician (e.g. trade update) must still preserve both.
  const r3 = res();
  updateUser({ user: { id: "u-admin" }, db, store, params: { id: techId }, body: { trade: "Electrician" } }, r3);
  assert.equal(r3.body.data.employee_code, "EMP-LEGACY-1");
  assert.equal(r3.body.data.worker_ref, staffId);
});

test("promoting a Technician to Supervisor keeps both the Staff ID and the stored legacy employee_code, and does not regress trade/national_id/payment_details clearing", () => {
  let n = 0;
  const db = { users: [{ id: "u-admin", role: "Admin", is_active: true }], audit_logs: [], clients: [] };
  const store = { id: (p) => `${p}-${++n}`, audit: () => {} };
  const res = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });

  const r1 = res();
  createUser({ user: { id: "u-admin" }, db, store, body: {
    name: "Demo Tech Two", email: "tech2@example.invalid", role: "Technician", password: "fictional-pass-123",
    employee_code: "EMP-LEGACY-2", trade: "Electrician", national_id: "FICT-NID-2"
  } }, r1);
  const techId = r1.body.data.id;
  const staffId = r1.body.data.worker_ref;
  assert.equal(r1.body.data.employee_code, "EMP-LEGACY-2");
  const target = db.users.find((u) => u.id === techId);
  target.payment_details = { bank: "Fictional Bank", account: "0000" };

  const r2 = res();
  updateUser({ user: { id: "u-admin" }, db, store, params: { id: techId }, body: { role: "Supervisor" } }, r2);
  assert.equal(r2.body.data.worker_ref, staffId, "the Staff ID is unaffected by the role change — it is not reassigned on promotion");
  // Fourth pass: the legacy payroll employee_code is now PRESERVED on role change away from
  // Technician — it is stored on the record itself and outlives any single role, same as the
  // Staff ID. toAdminManagedUser still only serializes employee_code for a Technician (unchanged
  // display gating, not touched by this patch), so it is correctly absent from THIS response —
  // the assertion below checks the STORED value directly, which is what the task asked to prove.
  assert.equal(target.employee_code, "EMP-LEGACY-2", "stored employee_code survives the promotion");
  assert.equal(r2.body.data.employee_code, undefined, "display gating for employee_code is unchanged: still Technician-only in the response");
  // Regression check: trade/national_id clearing and payment_details deletion on leaving
  // Technician are pre-existing, unrelated rules — this patch must not touch them.
  assert.equal(target.trade, null, "trade clearing on leaving Technician is unchanged");
  assert.equal(target.national_id, null, "national_id clearing on leaving Technician is unchanged");
  assert.equal(target.payment_details, undefined, "payment_details deletion on leaving Technician is unchanged");
});

// ── A previously-missed onboarding path: Admin-approved self-service access requests ──

test("approveAccessRequest also assigns a Staff ID when approved into Technician, Supervisor or any other employee role, none for Client Viewer", () => {
  let n = 0;
  function fixture() {
    return {
      db: {
        users: [{ id: "u-admin", role: "Admin", is_active: true }],
        clients: [{ id: "c1", name: "Fictional Client" }], access_requests: [{ id: "areq1", name: "Pat New", email: "pat@example.invalid", requested_role: "Technician", status: "Pending", created_at: new Date().toISOString() }],
        audit_logs: [], notifications: []
      },
      store: { id: (p) => `${p}-${++n}`, audit: () => {} }
    };
  }
  const res = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });

  const techFixture = fixture();
  const r1 = res();
  approveAccessRequest({ user: { id: "u-admin" }, db: techFixture.db, store: techFixture.store, params: { id: "areq1" }, body: { role: "Technician" } }, r1);
  assert.match(r1.body.data.user.worker_ref, WORKER_REF_RE);

  const supFixture = fixture();
  const r2 = res();
  approveAccessRequest({ user: { id: "u-admin" }, db: supFixture.db, store: supFixture.store, params: { id: "areq1" }, body: { role: "Supervisor" } }, r2);
  assert.match(r2.body.data.user.worker_ref, WORKER_REF_RE);

  const financeFixture = fixture();
  const r3 = res();
  approveAccessRequest({ user: { id: "u-admin" }, db: financeFixture.db, store: financeFixture.store, params: { id: "areq1" }, body: { role: "Finance" } }, r3);
  assert.match(r3.body.data.user.worker_ref, WORKER_REF_RE, "every approved employee role is eligible as of the fourth pass");

  const clientFixture = fixture();
  const r4 = res();
  approveAccessRequest({ user: { id: "u-admin" }, db: clientFixture.db, store: clientFixture.store, params: { id: "areq1" }, body: { role: "Client Viewer", client_id: "c1" } }, r4);
  assert.equal(r4.body.data.user.worker_ref, undefined, "the customer portal role gets none");
});

// ── Duplicate checker is now a real, authorized operator action, not a bare importable function ──

test("getStaffIdDuplicates refuses a non-Admin with 403 and reveals nothing", () => {
  const db = {
    users: [
      { id: "u-admin", role: "Admin", is_active: true },
      { id: "u-sales", role: "Sales", is_active: true },
      { id: "a", role: "Technician", worker_ref: "ORW-SAME01" },
      { id: "b", role: "Supervisor", worker_ref: "ORW-SAME01" }
    ]
  };
  const res = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
  const r = res();
  let thrown = null;
  try { getStaffIdDuplicates({ user: { id: "u-sales" }, db }, r); } catch (e) { thrown = e; }
  assert.equal(thrown?.status, 403, "requirePermission throws a 403, caught by Express's error handler in production");
  assert.equal(r.body, undefined, "nothing is written to the response on refusal");
});

test("getStaffIdDuplicates lets an Admin run the same read-only duplicate report live", () => {
  const db = {
    users: [
      { id: "u-admin", role: "Admin", is_active: true },
      { id: "a", role: "Technician", worker_ref: "ORW-SAME01" },
      { id: "b", role: "Supervisor", worker_ref: "ORW-SAME01" },
      { id: "c", role: "Technician", worker_ref: "ORW-UNIQUE" }
    ]
  };
  const before = JSON.stringify(db);
  const res = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
  const r = res();
  getStaffIdDuplicates({ user: { id: "u-admin" }, db }, r);
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.body.data, { "ORW-SAME01": ["a", "b"] });
  assert.equal(JSON.stringify(db), before, "a read-only report changes nothing");
});

test("backfill script uses the shared destructive guard before any connection", () => {
  const src = readFileSync(new URL("../scripts/backfill-worker-refs.js", import.meta.url), "utf8");
  assert.ok(src.indexOf("requireDestructiveApply(") > -1 && src.indexOf("requireDestructiveApply(") < src.indexOf("new pg.Pool("));
  assert.ok(src.includes("BEGIN READ ONLY"), "preview uses a read-only transaction");
  assert.ok(src.includes("INSERT INTO store_backups") && src.indexOf("INSERT INTO store_backups") < src.lastIndexOf("UPDATE store SET data"), "apply snapshots inside its transaction before writing");
  assert.ok(src.includes("before-backfill-worker-refs") && src.includes("WORKER_REF_BACKFILL_ROLLBACK"), "rollback is tied to the migration snapshot and audited");
  assert.ok(src.includes("isDeepStrictEqual") && src.includes("selective rollback refused"), "rollback preserves unrelated store data and refuses changed technician profiles");
  assert.match(src, /APPROVAL_REF/);
});

test("backfill script with no mode exits without opening a database connection", () => {
  const script = fileURLToPath(new URL("../scripts/backfill-worker-refs.js", import.meta.url));
  const result = spawnSync(process.execPath, [script], { encoding: "utf8", env: { ...process.env, DATABASE_URL: "" } });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /No database connection was opened/);
});
