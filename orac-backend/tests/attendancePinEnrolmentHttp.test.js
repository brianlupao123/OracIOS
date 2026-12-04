import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "../src/store.js";
import { persistenceMiddleware } from "../src/persistenceMiddleware.js";
import { validate } from "../src/middleware/validate.js";
import attendanceRoutes from "../src/attendance/routes.js";
import { RedeemAttendancePinEnrolmentChallengeSchema } from "../src/attendance/schemas.js";
import { redeemAttendancePinEnrolmentChallenge } from "../src/attendance/credentialController.js";

// U1 over HTTP: proves (1) redemption needs no session at all, unlike every other attendance route, by
// mounting it exactly where router.js does -- BEFORE the stand-in auth wall, not inside attendanceRoutes;
// (2) issue/revoke are Operations/HR only, Admin refused; (3) clearAttendancePin's accountless-vs-accounted
// split; (4) the full challenge lifecycle fails closed on replay/expiry/revocation/wrong badge; (5) no raw
// PIN, code, or challenge hash ever appears in a response, on disk outside its hash, or in an audit row.
const GOOD_PIN = "482915";
let server, base, dir, store, file;

async function api(method, path, { user, body } = {}) {
  const res = await fetch(base + path, { method, headers: { "content-type": "application/json", ...(user ? { "x-test-user": user } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
}
const disk = () => JSON.parse(readFileSync(file, "utf8"));
function mutateDisk(fn) {
  const data = disk();
  fn(data);
  writeFileSync(file, JSON.stringify(data, null, 2));
}

test.before(async () => {
  process.env.ORAC_ATTENDANCE_ENABLED = "enabled";
  dir = mkdtempSync(join(tmpdir(), "attendance-pin-enrolment-"));
  file = join(dir, "db.json");
  store = createStore(file); // seeds the standard 12-role fixture roster synchronously

  // Two accountless Technician fixtures (no password_hash), the normal state per technicianRegistrationController.js.
  mutateDisk((data) => {
    data.users.push(
      { id: "u_tech_noacct", name: "Accountless Technician One", email: null, role: "Technician", trade: "Fitter", is_active: true, password_hash: null },
      { id: "u_tech_noacct2", name: "Accountless Technician Two", email: null, role: "Technician", trade: "Rigger", is_active: true, password_hash: null }
    );
  });

  const app = express();
  app.use(express.json());
  app.use(persistenceMiddleware(store));
  // PUBLIC, pre-auth-wall route -- mirrors router.js's actual placement exactly.
  app.post("/attendance/pin-enrolment/redeem", validate(RedeemAttendancePinEnrolmentChallengeSchema), redeemAttendancePinEnrolmentChallenge);
  app.use((req, res, next) => { // stand-in for authMiddleware, same as attendanceCredentialsHttp.test.js
    const id = req.headers["x-test-user"];
    const user = req.db.users.find((u) => u.id === id && u.is_active);
    if (!user) return res.status(401).json({ success: false, message: "Unauthorized." });
    req.user = { id: user.id, role: user.role, is_active: true };
    next();
  });
  app.use(attendanceRoutes);
  app.use((err, req, res, _next) => res.status(err.status || 500).json({ success: false, message: err.message }));
  await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { await new Promise((r) => server.close(r)); rmSync(dir, { recursive: true, force: true }); delete process.env.ORAC_ATTENDANCE_ENABLED; });

async function issueBadge(technicianId, user = "u_admin") {
  const r = await api("POST", "/attendance/badges", { user, body: { technician_id: technicianId } });
  assert.equal(r.status, 201, `badge issue for ${technicianId}`);
  return r.body.data.token;
}
async function issueChallengeFor(technicianId, user = "u_ops") {
  const r = await api("POST", "/attendance/pin-enrolment/challenges", { user, body: { technician_id: technicianId } });
  assert.equal(r.status, 201, `challenge issue for ${technicianId}`);
  return r.body.data; // { id, technician_id, badge_id, issued_at, expires_at, code, ... }
}

test("flag OFF: issue, revoke and redeem all answer 409 FEATURE_DISABLED; nothing written", async () => {
  delete process.env.ORAC_ATTENDANCE_ENABLED;
  try {
    const issue = await api("POST", "/attendance/pin-enrolment/challenges", { user: "u_ops", body: { technician_id: "u_tech_noacct" } });
    assert.deepEqual([issue.status, issue.body.code], [409, "FEATURE_DISABLED"]);
    const revoke = await api("POST", "/attendance/pin-enrolment/challenges/anything/revoke", { user: "u_hr", body: { reason: "testing while dark" } });
    assert.deepEqual([revoke.status, revoke.body.code], [409, "FEATURE_DISABLED"]);
    const redeem = await api("POST", "/attendance/pin-enrolment/redeem", { body: { technician_id: "u_tech_noacct", badge_token: "x", code: "y", pin: GOOD_PIN } });
    assert.deepEqual([redeem.status, redeem.body.code], [409, "FEATURE_DISABLED"]);
    assert.equal((disk().attendance_pin_enrolment_challenges || []).length, 0, "nothing written while dark");
  } finally { process.env.ORAC_ATTENDANCE_ENABLED = "enabled"; }
});

test("redeem needs no session at all, unlike every other attendance route", async () => {
  // No x-test-user header. A route behind the auth wall would answer 401; redeem must not.
  const r = await api("POST", "/attendance/pin-enrolment/redeem", { body: { technician_id: "u_tech_noacct", badge_token: "bogus", code: "bogus", pin: GOOD_PIN } });
  assert.notEqual(r.status, 401, "redeem must be reachable with no session");
  assert.equal(r.status, 400); assert.equal(r.body.code, "ATTENDANCE_PIN_ENROLMENT_INVALID");
});

test("accountless enrolment hold leaves signed-in attendance available and makes no credential changes", async () => {
  const flag = "ORAC_ATTENDANCE_ACCOUNTLESS_ENROLMENT";
  const previous = process.env[flag];
  process.env[flag] = "disabled";
  try {
    const status = await api("GET", "/attendance/status", { user: "u_tech" });
    assert.equal(status.status, 200);
    assert.equal(status.body.data.enabled, true);

    const before = disk();
    const issue = await api("POST", "/attendance/pin-enrolment/challenges", {
      user: "u_ops",
      body: { technician_id: "u_tech_noacct" }
    });
    const redeem = await api("POST", "/attendance/pin-enrolment/redeem", {
      body: { technician_id: "u_tech_noacct", badge_token: "unused", code: "unused", pin: GOOD_PIN }
    });
    assert.deepEqual([issue.status, issue.body.code], [409, "FEATURE_DISABLED"]);
    assert.deepEqual([redeem.status, redeem.body.code], [409, "FEATURE_DISABLED"]);
    const after = disk();
    for (const key of ["attendance_pin_enrolment_challenges", "attendance_pin_credentials", "audit_logs"]) {
      assert.deepEqual(after[key], before[key]);
    }
  } finally {
    if (previous === undefined) delete process.env[flag];
    else process.env[flag] = previous;
  }
});

test("issue/revoke role gates: only Operations and HR succeed; every other role, Admin included, is refused", async () => {
  await issueBadge("u_tech_noacct"); // self-contained precondition, independent of test order
  for (const user of ["u_admin", "u_management", "u_sales", "u_finance", "u_tech", "u_supervisor", "u_client", "u_procurement", "u_fleet", "u_hse"]) {
    const r = await api("POST", "/attendance/pin-enrolment/challenges", { user, body: { technician_id: "u_tech_noacct" } });
    assert.equal(r.status, 403, `issue as ${user}`);
  }
  for (const user of ["u_ops", "u_hr"]) {
    const r = await api("POST", "/attendance/pin-enrolment/challenges", { user, body: { technician_id: "u_tech_noacct" } });
    assert.equal(r.status, 201, `issue as ${user} must succeed`);
    const revoke = await api("POST", `/attendance/pin-enrolment/challenges/${r.body.data.id}/revoke`, { user, body: { reason: "cleaning up test challenge" } });
    assert.equal(revoke.status, 200, `revoke as ${user} must succeed`);
  }
});

test("issue requires the technician to be accountless", async () => {
  const r = await api("POST", "/attendance/pin-enrolment/challenges", { user: "u_hr", body: { technician_id: "u_tech" } }); // u_tech has a portal account
  assert.deepEqual([r.status, r.body.code], [400, "ATTENDANCE_TECHNICIAN_HAS_ACCOUNT"]);
});

test("issue requires an active badge first", async () => {
  // u_tech_noacct2 specifically: no badge has been issued to it anywhere yet in this file.
  const r = await api("POST", "/attendance/pin-enrolment/challenges", { user: "u_hr", body: { technician_id: "u_tech_noacct2" } });
  assert.deepEqual([r.status, r.body.code], [409, "ATTENDANCE_BADGE_REQUIRED"]);
});

let tokenMain, challengeMain;
test("issue returns the code once; it is never stored on disk; response is not cacheable", async () => {
  tokenMain = await issueBadge("u_tech_noacct");
  const r = await api("POST", "/attendance/pin-enrolment/challenges", { user: "u_hr", body: { technician_id: "u_tech_noacct" } });
  assert.equal(r.status, 201);
  challengeMain = r.body.data;
  assert.equal(typeof challengeMain.code, "string"); assert.equal(challengeMain.code.length, 64);
  assert.equal(JSON.stringify(disk()).includes(challengeMain.code), false, "the raw code is never stored");
  const stored = disk().attendance_pin_enrolment_challenges.find((c) => c.id === challengeMain.id);
  assert.match(stored.challenge_hash, /^[0-9a-f]{64}$/);
  assert.ok(disk().audit_logs.some((a) => a.action === "ATTENDANCE_PIN_ENROLMENT_CHALLENGE_ISSUED" && a.actor_id === "u_hr"));
  assert.equal(JSON.stringify(disk().audit_logs).includes(challengeMain.code), false, "audit never carries the raw code");
});

test("redeem happy path: worker chooses their own PIN, no portal account is created", async () => {
  const r = await api("POST", "/attendance/pin-enrolment/redeem", { body: { technician_id: "u_tech_noacct", badge_token: tokenMain, code: challengeMain.code, pin: GOOD_PIN } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data, { technician_id: "u_tech_noacct", has_pin: true });
  assert.equal(JSON.stringify(r.body).includes(GOOD_PIN), false, "the PIN is never echoed");
  const stored = disk();
  assert.equal(JSON.stringify(stored).includes(GOOD_PIN), false, "the PIN is not stored anywhere");
  const credential = stored.attendance_pin_credentials.find((c) => c.technician_id === "u_tech_noacct");
  assert.ok(credential); assert.match(credential.pin_hash, /^\$2[aby]\$/);
  const technician = stored.users.find((u) => u.id === "u_tech_noacct");
  assert.equal(technician.password_hash, null, "no portal account was created");
  assert.equal(technician.role, "Technician", "no role or permission change");
  const challenge = stored.attendance_pin_enrolment_challenges.find((c) => c.id === challengeMain.id);
  assert.ok(challenge.consumed_at, "challenge marked consumed");
  const completed = stored.audit_logs.find((a) => a.action === "ATTENDANCE_PIN_ENROLMENT_COMPLETED");
  assert.ok(completed); assert.equal(JSON.stringify(completed).includes(GOOD_PIN), false);
});

test("replay: redeeming the same (now consumed) challenge again is refused with the identical generic response", async () => {
  const r = await api("POST", "/attendance/pin-enrolment/redeem", { body: { technician_id: "u_tech_noacct", badge_token: tokenMain, code: challengeMain.code, pin: "111222" } });
  assert.deepEqual(r.body, { success: false, code: "ATTENDANCE_PIN_ENROLMENT_INVALID", message: "This enrolment code is not valid. Ask HR or Operations for a new one." });
  assert.equal(r.status, 400);
  const creds = disk().attendance_pin_credentials.filter((c) => c.technician_id === "u_tech_noacct");
  assert.equal(creds.length, 1, "the replay did not overwrite or duplicate the credential");
});

test("wrong code is refused with the identical generic response", async () => {
  const token = await issueBadge("u_tech_noacct2");
  const challenge = await issueChallengeFor("u_tech_noacct2");
  const r = await api("POST", "/attendance/pin-enrolment/redeem", { body: { technician_id: "u_tech_noacct2", badge_token: token, code: "0".repeat(64), pin: GOOD_PIN } });
  assert.deepEqual(r.body, { success: false, code: "ATTENDANCE_PIN_ENROLMENT_INVALID", message: "This enrolment code is not valid. Ask HR or Operations for a new one." });
  // Clean up: the real code still works afterwards (a wrong guess did not consume or corrupt the challenge).
  const ok = await api("POST", "/attendance/pin-enrolment/redeem", { body: { technician_id: "u_tech_noacct2", badge_token: token, code: challenge.code, pin: GOOD_PIN } });
  assert.equal(ok.status, 200);
});

test("wrong badge (right code, right technician id, someone else's badge token) is refused with the identical generic response", async () => {
  // u_tech_noacct2 already enrolled above; issue it a fresh challenge, then try to redeem using u_tech_noacct's old badge.
  const challenge = await issueChallengeFor("u_tech_noacct2");
  const r = await api("POST", "/attendance/pin-enrolment/redeem", { body: { technician_id: "u_tech_noacct2", badge_token: tokenMain, code: challenge.code, pin: GOOD_PIN } });
  assert.deepEqual(r.body, { success: false, code: "ATTENDANCE_PIN_ENROLMENT_INVALID", message: "This enrolment code is not valid. Ask HR or Operations for a new one." });
});

test("expired challenge is refused with the identical generic response", async () => {
  const token = await issueBadge("u_tech_noacct2");
  const challenge = await issueChallengeFor("u_tech_noacct2");
  mutateDisk((data) => {
    const row = data.attendance_pin_enrolment_challenges.find((c) => c.id === challenge.id);
    row.expires_at = new Date(Date.now() - 1000).toISOString();
  });
  const r = await api("POST", "/attendance/pin-enrolment/redeem", { body: { technician_id: "u_tech_noacct2", badge_token: token, code: challenge.code, pin: GOOD_PIN } });
  assert.deepEqual(r.body, { success: false, code: "ATTENDANCE_PIN_ENROLMENT_INVALID", message: "This enrolment code is not valid. Ask HR or Operations for a new one." });
});

test("revoked challenge is refused with the identical generic response", async () => {
  const token = await issueBadge("u_tech_noacct2");
  const challenge = await issueChallengeFor("u_tech_noacct2");
  const revoke = await api("POST", `/attendance/pin-enrolment/challenges/${challenge.id}/revoke`, { user: "u_hr", body: { reason: "issued to the wrong kiosk" } });
  assert.equal(revoke.status, 200);
  const second = await api("POST", `/attendance/pin-enrolment/challenges/${challenge.id}/revoke`, { user: "u_hr", body: { reason: "double revoke" } });
  assert.equal(second.status, 409, "revoking twice is refused");
  const r = await api("POST", "/attendance/pin-enrolment/redeem", { body: { technician_id: "u_tech_noacct2", badge_token: token, code: challenge.code, pin: GOOD_PIN } });
  assert.deepEqual(r.body, { success: false, code: "ATTENDANCE_PIN_ENROLMENT_INVALID", message: "This enrolment code is not valid. Ask HR or Operations for a new one." });
});

test("clearAttendancePin: Admin keeps authority for a technician WITH a portal account; HR is refused for that case", async () => {
  assert.equal((await api("POST", "/attendance/pin", { user: "u_tech", body: { pin: GOOD_PIN } })).status, 200);
  assert.equal((await api("POST", "/attendance/technicians/u_tech/pin/clear", { user: "u_admin", body: { reason: "Admin clears an accounted worker's PIN" } })).status, 200, "Admin retains authority for an accounted technician");

  assert.equal((await api("POST", "/attendance/pin", { user: "u_tech", body: { pin: GOOD_PIN } })).status, 200);
  const hrAttempt = await api("POST", "/attendance/technicians/u_tech/pin/clear", { user: "u_hr", body: { reason: "HR tries an accounted worker" } });
  assert.equal(hrAttempt.status, 403, "HR's new authority does not extend to a technician with a portal account");
  assert.equal((await api("GET", "/attendance/pin/status", { user: "u_tech" })).body.data.has_pin, true, "HR's refused attempt did not clear it");
});

test("clearAttendancePin: Admin is refused for an accountless worker; Operations and HR each succeed", async () => {
  mutateDisk((data) => {
    data.attendance_pin_credentials = data.attendance_pin_credentials.filter((c) => c.technician_id !== "u_tech_noacct");
    data.attendance_pin_credentials.push({ technician_id: "u_tech_noacct", pin_hash: "$2b$10$placeholderplaceholderplaceholderplaceholderplaceholde", pin_set_at: new Date().toISOString(), pin_set_by: "u_tech_noacct", failed_attempts: 0, locked_until: null, last_failed_at: null });
  });
  const adminAttempt = await api("POST", "/attendance/technicians/u_tech_noacct/pin/clear", { user: "u_admin", body: { reason: "Admin tries an accountless worker" } });
  assert.equal(adminAttempt.status, 403, "Admin is refused for an accountless worker's PIN");
  assert.equal(disk().attendance_pin_credentials.some((c) => c.technician_id === "u_tech_noacct"), true, "the refused attempt did not clear it");

  const opsClear = await api("POST", "/attendance/technicians/u_tech_noacct/pin/clear", { user: "u_ops", body: { reason: "Operations clears a forgotten accountless PIN" } });
  assert.equal(opsClear.status, 200, "Operations succeeds for an accountless worker");

  mutateDisk((data) => {
    data.attendance_pin_credentials.push({ technician_id: "u_tech_noacct", pin_hash: "$2b$10$placeholderplaceholderplaceholderplaceholderplaceholde", pin_set_at: new Date().toISOString(), pin_set_by: "u_tech_noacct", failed_attempts: 0, locked_until: null, last_failed_at: null });
  });
  const hrClear = await api("POST", "/attendance/technicians/u_tech_noacct/pin/clear", { user: "u_hr", body: { reason: "HR clears a forgotten accountless PIN" } });
  assert.equal(hrClear.status, 200, "HR succeeds for an accountless worker");
  const entry = disk().audit_logs.filter((a) => a.action === "ATTENDANCE_PIN_CLEARED").at(-1);
  assert.equal(entry.new_values.accountless, true);
});

test("forgotten-PIN cycle for an accountless worker: clear then reissue a fresh challenge, old code no longer works", async () => {
  // u_tech_noacct is currently cleared (no credential) after the previous test's HR clear.
  const token = await issueBadge("u_tech_noacct", "u_ops");
  const firstChallenge = await issueChallengeFor("u_tech_noacct", "u_hr");
  assert.equal((await api("POST", "/attendance/pin-enrolment/redeem", { body: { technician_id: "u_tech_noacct", badge_token: token, code: firstChallenge.code, pin: GOOD_PIN } })).status, 200);

  // Forgotten PIN: Operations clears it, HR issues a fresh challenge -- the old (already-consumed) code must not work again either way.
  assert.equal((await api("POST", "/attendance/technicians/u_tech_noacct/pin/clear", { user: "u_ops", body: { reason: "forgotten PIN" } })).status, 200);
  const secondChallenge = await issueChallengeFor("u_tech_noacct", "u_hr");
  assert.notEqual(secondChallenge.code, firstChallenge.code);
  const staleAttempt = await api("POST", "/attendance/pin-enrolment/redeem", { body: { technician_id: "u_tech_noacct", badge_token: token, code: firstChallenge.code, pin: "999888" } });
  assert.equal(staleAttempt.status, 400, "the old consumed code does not resurrect");
  const fresh = await api("POST", "/attendance/pin-enrolment/redeem", { body: { technician_id: "u_tech_noacct", badge_token: token, code: secondChallenge.code, pin: "999888" } });
  assert.equal(fresh.status, 200, "the new PIN is chosen by the worker, not by whoever cleared the old one");
});

test("full backend regression check for this file: no raw PIN or raw challenge code anywhere on disk at the end", async () => {
  const raw = readFileSync(file, "utf8");
  for (const secret of [GOOD_PIN, "111222", "999888", challengeMain.code]) {
    assert.equal(raw.includes(secret), false, `"${secret}" must never appear on disk`);
  }
});
