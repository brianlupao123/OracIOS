// Printable Staff ID Card: template/renderer, scoped view permission, and the reissue workflow.
// Builds on workerRef.test.js (eligibility, issuance, duplicate checker) without repeating it.
// Fictional data only.
import test from "node:test";
import assert from "node:assert/strict";
import { buildStaffIdCardModel, renderStaffIdCardHtml } from "../src/staffIdCard.js";
import { getStaffIdCard, getStaffIdCardData, postIssueStaffIdCard, postReissueStaffIdCard } from "../src/controllers/staffIdCardController.js";
import { createUser } from "../src/controllers/adminController.js";
import { WORKER_REF_RE } from "../src/workerRef.js";

function res() {
  return {
    statusCode: 200, headers: {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    type(t) { this._type = t; return this; },
    send(b) { this.sent = b; return this; },
    setHeader(k, v) { this.headers[k] = v; return this; }
  };
}

// ── Template/renderer ──

test("buildStaffIdCardModel: null for an ineligible role or a missing/invalid worker_ref", () => {
  assert.equal(buildStaffIdCardModel(null), null);
  assert.equal(buildStaffIdCardModel({ role: "Client Viewer", worker_ref: "ORW-ABCDEF" }), null, "Client Viewer (the customer portal role) is never eligible regardless of what's on the record");
  assert.equal(buildStaffIdCardModel({ role: "Technician" }), null, "no worker_ref yet");
  assert.equal(buildStaffIdCardModel({ role: "Technician", worker_ref: "not-a-real-ref" }), null);
});

test("buildStaffIdCardModel: shape for a Technician and for a login-less artisan profile", () => {
  const tech = buildStaffIdCardModel({ id: "u1", name: "Demo Tech", role: "Technician", trade: "Fitter", worker_ref: "ORW-ABCDEF", staff_id_card_issued_at: "2026-01-02T00:00:00.000Z" });
  assert.match(tech.staff_id, WORKER_REF_RE);
  assert.equal(tech.role, "Technician");
  assert.equal(tech.trade, "Fitter");
  assert.equal(tech.reissue_count, 0);

  const artisan = buildStaffIdCardModel({ id: "u2", name: "Demo Artisan", role: null, worker_type: "contractor", trade: "Welder", worker_ref: "ORW-GHJKMN", created_at: "2026-01-01T00:00:00.000Z", staff_id_card_issued_at: "2026-01-09T00:00:00.000Z" });
  assert.match(artisan.staff_id, WORKER_REF_RE);
  assert.equal(artisan.role, "Technician", "a login-less artisan profile is displayed as Technician even though role is null on the record");
  assert.equal(artisan.last_issued_at, "2026-01-09T00:00:00.000Z", "uses the recorded issue date");
});

test("renderStaffIdCardHtml: shows the Staff ID clearly labelled, never the legacy employee_code, and escapes hostile input", () => {
  const html = renderStaffIdCardHtml({ id: "u1", name: '<script>alert(1)</script>', role: "Technician", trade: "Fitter", staff_id: "ORW-ABCDEF", reissue_count: 0, last_issued_at: "2026-01-01T00:00:00.000Z" });
  assert.match(html, /ORW-ABCDEF/);
  assert.match(html, /ORAC Staff ID \(not a payroll number\)/);
  assert.doesNotMatch(html, /<script>/, "name is HTML-escaped");
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /employee_code|EMP-/i, "the model never carries employee_code, so it can never appear on the printed card");
});

test("renderStaffIdCardHtml: reissued cards say so, with the count and date", () => {
  const html = renderStaffIdCardHtml({ id: "u1", name: "Demo Tech", role: "Technician", trade: null, staff_id: "ORW-ABCDEF", reissue_count: 2, last_issued_at: "2026-03-01T00:00:00.000Z" });
  assert.match(html, /Reissued 2 times/);
});

// ── Scoped view permission ──

function worldWithStaff() {
  return {
    users: [
      { id: "u-admin", role: "Admin", is_active: true },
      { id: "u-hr", role: "Human Resources", is_active: true }, // holds no manageUsers permission
      { id: "u-tech", role: "Technician", name: "Demo Tech", trade: "Fitter", worker_ref: "ORW-TECH01", is_active: true, staff_id_card_issued_at: "2026-01-09T00:00:00.000Z" },
      { id: "u-tech-2", role: "Technician", name: "Other Tech", worker_ref: "ORW-TECH02", is_active: true },
      { id: "u-sup", role: "Supervisor", name: "Demo Supervisor", worker_ref: "ORW-SPV001", is_active: true, staff_id_card_issued_at: "2026-01-09T00:00:00.000Z" },
      { id: "u-client", role: "Client Viewer", name: "Demo Client Viewer", is_active: true }
    ],
    audit_logs: []
  };
}

test("a staff member can view their own card", () => {
  const db = worldWithStaff();
  const r = res();
  getStaffIdCard({ user: { id: "u-tech" }, db, params: { id: "u-tech" } }, r);
  assert.equal(r.statusCode, 200);
  assert.equal(r._type, "text/html");
  assert.match(r.sent, /ORW-TECH01/);
});

test("manageUsers (Admin) can view anyone's card", () => {
  const db = worldWithStaff();
  const r = res();
  getStaffIdCard({ user: { id: "u-admin" }, db, params: { id: "u-sup" } }, r);
  assert.equal(r.statusCode, 200);
  assert.match(r.sent, /ORW-SPV001/);
});

test("an unrelated staff member is refused — real permission check, not just a unit assertion on the data", () => {
  const db = worldWithStaff();
  const r = res();
  getStaffIdCard({ user: { id: "u-tech-2" }, db, params: { id: "u-tech" } }, r);
  assert.equal(r.statusCode, 403);
  assert.doesNotMatch(JSON.stringify(r.body), /ORW-TECH01/, "a refusal must never leak the card data");
});

test("a role holding no manageUsers permission (e.g. Human Resources here) cannot view someone else's card either", () => {
  const db = worldWithStaff();
  const r = res();
  getStaffIdCard({ user: { id: "u-hr" }, db, params: { id: "u-tech" } }, r);
  assert.equal(r.statusCode, 403);
});

test("an ineligible role (Client Viewer, the customer portal role) has no card to view, even for themselves", () => {
  const db = worldWithStaff();
  const r = res();
  getStaffIdCard({ user: { id: "u-client" }, db, params: { id: "u-client" } }, r);
  assert.equal(r.statusCode, 400);
});

test("a missing user id is a 404, not a leak", () => {
  const db = worldWithStaff();
  const r = res();
  getStaffIdCard({ user: { id: "u-admin" }, db, params: { id: "u-nobody" } }, r);
  assert.equal(r.statusCode, 404);
});

// ── Reissue workflow ──

test("reissue requires manageUsers — refused with the same real permission check as the duplicate checker", () => {
  const db = worldWithStaff();
  const r = res();
  let thrown = null;
  try { postReissueStaffIdCard({ user: { id: "u-tech" }, db, store: { audit: () => {} }, params: { id: "u-tech" } }, r); } catch (e) { thrown = e; }
  assert.equal(thrown?.status, 403, "a staff member may view their own card but not reissue it");
  assert.equal(db.users.find((u) => u.id === "u-tech").staff_id_card_reissue_count, undefined);
});

test("reissue keeps the same worker_ref and legacy employee_code, just records a new printed instance", () => {
  let n = 0;
  const db = { users: [{ id: "u-admin", role: "Admin", is_active: true }], audit_logs: [], clients: [] };
  const store = { id: (p) => `${p}-${++n}`, audit(d, actor, type, id, action, o, nv) { d.audit_logs.push({ actor_id: actor.id, type, id, action, old: o, new: nv }); } };
  const createRes = res();
  createUser({ user: { id: "u-admin" }, db, store, body: { name: "Demo Tech", email: "reissue-tech@example.invalid", role: "Technician", password: "fictional-pass-123", employee_code: "EMP-LEGACY-9" } }, createRes);
  const techId = createRes.body.data.id;
  const staffId = createRes.body.data.worker_ref;
  const issued = res();
  postIssueStaffIdCard({ user: { id: "u-admin" }, db, store, params: { id: techId } }, issued);
  assert.equal(issued.statusCode, 200);

  const r1 = res();
  postReissueStaffIdCard({ user: { id: "u-admin" }, db, store, params: { id: techId } }, r1);
  assert.equal(r1.statusCode, 200);
  assert.equal(r1.body.data.worker_ref, staffId, "reissuing never changes the Staff ID");
  assert.equal(r1.body.data.staff_id_card_reissue_count, 1);
  assert.ok(r1.body.data.staff_id_card_last_issued_at);

  const employeeCodeAfter = db.users.find((u) => u.id === techId).employee_code;
  assert.equal(employeeCodeAfter, "EMP-LEGACY-9", "reissuing the card must not touch the legacy employee_code");

  // A second reissue: idempotency-style proof that the underlying identifiers still never move,
  // while the reissue count itself does advance (it is deliberately not idempotent — each call is a
  // genuinely new printed instance).
  const r2 = res();
  postReissueStaffIdCard({ user: { id: "u-admin" }, db, store, params: { id: techId } }, r2);
  assert.equal(r2.body.data.worker_ref, staffId);
  assert.equal(r2.body.data.staff_id_card_reissue_count, 2);
  assert.equal(db.users.find((u) => u.id === techId).employee_code, "EMP-LEGACY-9");

  const audited = db.audit_logs.filter((a) => a.action === "STAFF_ID_CARD_REISSUED");
  assert.equal(audited.length, 2);

  // The reissued card itself can be viewed and shows the updated reissue count.
  const view = res();
  getStaffIdCard({ user: { id: "u-admin" }, db, params: { id: techId } }, view);
  assert.match(view.sent, /Reissued 2 times/);
});

test("reissue on an ineligible role is refused with 400, not silently accepted", () => {
  const db = worldWithStaff();
  const r = res();
  postReissueStaffIdCard({ user: { id: "u-admin" }, db, store: { audit: () => {} }, params: { id: "u-client" } }, r);
  assert.equal(r.statusCode, 400);
});

// ── JSON document-data counterpart, for the frontend print page (reuses api/client.js's
// openDocument helper, same as the rest of the app's printable documents) ──

test("getStaffIdCardData: same permission/eligibility rules as the HTML view, but returns JSON with no employee_code", () => {
  const db = worldWithStaff();
  const self = res();
  getStaffIdCardData({ user: { id: "u-tech" }, db, params: { id: "u-tech" } }, self);
  assert.equal(self.statusCode, 200);
  assert.equal(self.body.data.staff_id, "ORW-TECH01");
  assert.equal(self.body.data.employee_code, undefined);

  const unrelated = res();
  getStaffIdCardData({ user: { id: "u-tech-2" }, db, params: { id: "u-tech" } }, unrelated);
  assert.equal(unrelated.statusCode, 403);
  assert.doesNotMatch(JSON.stringify(unrelated.body), /ORW-TECH01/);

  const ineligible = res();
  getStaffIdCardData({ user: { id: "u-client" }, db, params: { id: "u-client" } }, ineligible);
  assert.equal(ineligible.statusCode, 400);
});

// ── Issue action, distinct from view and reissue; and Idempotency-Key retry safety for both ──

function issueWorld() {
  let n = 0;
  const db = { users: [{ id: "u-admin", role: "Admin", is_active: true }], audit_logs: [], clients: [] };
  const store = { id: (p) => `${p}-${++n}`, audit(d, actor, type, id, action, o, nv) { d.audit_logs.push({ actor_id: actor.id, type, id, action, old: o, new: nv }); } };
  const createRes = res();
  createUser({ user: { id: "u-admin" }, db, store, body: { name: "Demo Issue Tech", email: "issue-tech@example.invalid", role: "Technician", password: "fictional-pass-123" } }, createRes);
  return { db, store, techId: createRes.body.data.id, staffId: createRes.body.data.worker_ref };
}

test("an assigned Staff ID cannot be printed or reissued before Admin issues the card", (t) => {
  const { db, store, techId, staffId } = issueWorld();
  const worker = db.users.find((user) => user.id === techId);
  worker.created_at = "2026-01-01T00:00:00.000Z";
  worker.staff_id_card_last_issued_at = worker.created_at;
  const before = db.audit_logs.length;

  for (const viewer of [techId, "u-admin"]) {
    for (const getCard of [getStaffIdCard, getStaffIdCardData]) {
      const result = res();
      getCard({ user: { id: viewer }, db, params: { id: techId } }, result);
      assert.equal(result.statusCode, 409);
      assert.equal(result.body.code, "STAFF_ID_CARD_NOT_ISSUED");
      assert.equal(result.sent, undefined);
      assert.doesNotMatch(JSON.stringify(result.body), new RegExp(staffId));
      assert.equal(result.headers["Cache-Control"], "no-store");
    }
  }

  const reissue = res();
  postReissueStaffIdCard({ user: { id: "u-admin" }, db, store, params: { id: techId } }, reissue);
  assert.equal(reissue.statusCode, 409);
  assert.equal(db.audit_logs.length, before);
  assert.equal(worker.staff_id_card_issued_at, undefined);

  const actualIssueDate = "2026-12-13T10:00:00.000Z";
  t.mock.method(Date, "now", () => Date.parse(actualIssueDate));
  postIssueStaffIdCard({ user: { id: "u-admin" }, db, store, params: { id: techId } }, res());
  const issued = res();
  getStaffIdCardData({ user: { id: techId }, db, params: { id: techId } }, issued);
  assert.equal(issued.statusCode, 200);
  assert.equal(issued.body.data.last_issued_at, actualIssueDate);
  assert.equal(issued.body.data.staff_id, staffId);
  assert.equal(db.audit_logs.length, before + 1);
  assert.equal(db.audit_logs.filter(({ action }) => action === "STAFF_ID_CARD_ISSUED").length, 1);
});

test("a recorded historical reissue supplies the date without inventing a new first issue", () => {
  const { db, store, techId } = issueWorld();
  const worker = db.users.find((user) => user.id === techId);
  worker.staff_id_card_reissue_count = 2;
  worker.staff_id_card_last_issued_at = "2026-11-10T06:30:00.000Z";
  assert.equal(buildStaffIdCardModel(worker).last_issued_at, worker.staff_id_card_last_issued_at);

  const issue = res();
  const before = db.audit_logs.length;
  postIssueStaffIdCard({ user: { id: "u-admin" }, db, store, params: { id: techId } }, issue);
  assert.equal(issue.statusCode, 200);
  assert.equal(issue.body.data.staff_id_card_issued_at, null);
  assert.equal(issue.body.data.staff_id_card_reissue_count, 2);
  assert.equal(db.audit_logs.length, before);
});

test("issue requires manageUsers, then records exactly one STAFF_ID_CARD_ISSUED event even if called again without a key", () => {
  const { db, store, techId, staffId } = issueWorld();
  let thrown = null;
  try { postIssueStaffIdCard({ user: { id: techId }, db, store, params: { id: techId } }, res()); } catch (e) { thrown = e; }
  assert.equal(thrown?.status, 403, "a staff member may not issue their own card");

  const r1 = res();
  postIssueStaffIdCard({ user: { id: "u-admin" }, db, store, params: { id: techId } }, r1);
  assert.equal(r1.statusCode, 200);
  assert.equal(r1.body.data.worker_ref, staffId);
  assert.ok(r1.body.data.staff_id_card_issued_at);

  // Calling issue again (no Idempotency-Key, e.g. an Admin clicking the button a second time by
  // mistake) must not create a second issuance event — issuing is idempotent on the record itself.
  const r2 = res();
  postIssueStaffIdCard({ user: { id: "u-admin" }, db, store, params: { id: techId } }, r2);
  assert.equal(r2.statusCode, 200);
  assert.equal(r2.body.data.staff_id_card_issued_at, r1.body.data.staff_id_card_issued_at);
  const issued = db.audit_logs.filter((a) => a.action === "STAFF_ID_CARD_ISSUED");
  assert.equal(issued.length, 1, "exactly one issuance event regardless of how many times issue is called");
});

test("a retry of the same issue call (same Idempotency-Key) replays the original response instead of creating a second event", () => {
  const { db, store, techId } = issueWorld();
  const key = "11111111-1111-4111-8111-111111111111";
  const r1 = res();
  postIssueStaffIdCard({ user: { id: "u-admin" }, db, store, idempotencyKey: key, params: { id: techId } }, r1);
  assert.equal(r1.statusCode, 200);
  assert.equal(r1.headers["Idempotency-Replayed"], undefined);

  const r2 = res();
  postIssueStaffIdCard({ user: { id: "u-admin" }, db, store, idempotencyKey: key, params: { id: techId } }, r2);
  assert.equal(r2.statusCode, 200);
  assert.equal(r2.headers["Idempotency-Replayed"], "true");
  assert.equal(r2.body.idempotent_replay, true);
  assert.deepEqual(r2.body.data, r1.body.data);

  const issued = db.audit_logs.filter((a) => a.action === "STAFF_ID_CARD_ISSUED");
  assert.equal(issued.length, 1, "a retried issue call records only one event");
});

test("reissue: without a key every call still advances the count (unchanged); with a key, a retry replays instead of reissuing again", () => {
  const { db, store, techId, staffId } = issueWorld();
  postIssueStaffIdCard({ user: { id: "u-admin" }, db, store, params: { id: techId } }, res());

  // No key: two distinct admin actions, two distinct reissues — same as the prior pass.
  const plain1 = res();
  postReissueStaffIdCard({ user: { id: "u-admin" }, db, store, params: { id: techId } }, plain1);
  assert.equal(plain1.body.data.staff_id_card_reissue_count, 1);
  const plain2 = res();
  postReissueStaffIdCard({ user: { id: "u-admin" }, db, store, params: { id: techId } }, plain2);
  assert.equal(plain2.body.data.staff_id_card_reissue_count, 2);

  // With a key: a genuine retry of the SAME reissue call must not advance the count a second time.
  const key = "22222222-2222-4222-8222-222222222222";
  const r1 = res();
  postReissueStaffIdCard({ user: { id: "u-admin" }, db, store, idempotencyKey: key, params: { id: techId } }, r1);
  assert.equal(r1.body.data.staff_id_card_reissue_count, 3);
  const r2 = res();
  postReissueStaffIdCard({ user: { id: "u-admin" }, db, store, idempotencyKey: key, params: { id: techId } }, r2);
  assert.equal(r2.headers["Idempotency-Replayed"], "true");
  assert.equal(r2.body.data.staff_id_card_reissue_count, 3, "the retried call must not advance the count again");
  assert.equal(r2.body.data.worker_ref, staffId);

  const reissued = db.audit_logs.filter((a) => a.action === "STAFF_ID_CARD_REISSUED");
  assert.equal(reissued.length, 3, "two plain reissues plus one genuinely new keyed reissue — the retry added no new event");
});

test("a reused Idempotency-Key against a different person is refused as a conflict, not silently replayed", () => {
  const { db, store, techId } = issueWorld();
  const createRes = res();
  createUser({ user: { id: "u-admin" }, db, store, body: { name: "Other Tech", email: "other-issue-tech@example.invalid", role: "Technician", password: "fictional-pass-123" } }, createRes);
  const otherTechId = createRes.body.data.id;

  const key = "33333333-3333-4333-8333-333333333333";
  const r1 = res();
  postIssueStaffIdCard({ user: { id: "u-admin" }, db, store, idempotencyKey: key, params: { id: techId } }, r1);
  assert.equal(r1.statusCode, 200);

  const r2 = res();
  postIssueStaffIdCard({ user: { id: "u-admin" }, db, store, idempotencyKey: key, params: { id: otherTechId } }, r2);
  assert.equal(r2.statusCode, 409);
  assert.equal(r2.body.code, "IDEMPOTENCY_KEY_CONFLICT");
});
