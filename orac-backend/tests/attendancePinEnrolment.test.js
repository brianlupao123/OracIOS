import test from "node:test";
import assert from "node:assert/strict";
import {
  ensureEnrolmentCollection, issueChallenge, findChallengeById, findActiveChallenge,
  isChallengeLive, revokeChallenge, matchChallenge, consumeChallenge, challengeView
} from "../src/attendance/pinEnrolment.js";

// Pure module tests for the U1 accountless-worker enrolment challenge (no HTTP, no permissions).

test("issueChallenge stores only a digest, never the raw code", () => {
  const db = {};
  const { challenge, code } = issueChallenge(db, { technicianId: "u_tech_x", badgeId: "bdg_1", issuedBy: "u_hr", nowMs: 1000 });
  assert.equal(typeof code, "string");
  assert.equal(code.length, 64, "256 bits as hex");
  assert.notEqual(challenge.challenge_hash, code);
  assert.match(challenge.challenge_hash, /^[0-9a-f]{64}$/, "sha256 hex digest");
  assert.equal(JSON.stringify(db).includes(code), false, "the raw code is never stored anywhere in the db");
  assert.equal(JSON.stringify(challengeView(challenge)).includes(code), false);
  assert.equal(JSON.stringify(challengeView(challenge)).includes(challenge.challenge_hash), false, "challengeView never leaks the hash either");
});

test("ensureEnrolmentCollection is idempotent and lazy, matching ensureCollections' pattern", () => {
  const db = {};
  ensureEnrolmentCollection(db);
  assert.deepEqual(db.attendance_pin_enrolment_challenges, []);
  db.attendance_pin_enrolment_challenges.push({ id: "x" });
  ensureEnrolmentCollection(db);
  assert.equal(db.attendance_pin_enrolment_challenges.length, 1, "does not reset an existing array");
});

test("issuing a second challenge for the same technician retires the first (replacement, like issueSetupToken)", () => {
  const db = {};
  const first = issueChallenge(db, { technicianId: "u_tech_x", badgeId: "bdg_1", issuedBy: "u_hr", nowMs: 1000 });
  const second = issueChallenge(db, { technicianId: "u_tech_x", badgeId: "bdg_1", issuedBy: "u_ops", nowMs: 2000 });
  assert.equal(first.challenge.revoked_at, new Date(2000).toISOString());
  assert.equal(first.challenge.revoked_reason, "superseded_by_reissue");
  assert.equal(second.challenge.revoked_at, null);
  assert.equal(findActiveChallenge(db, "u_tech_x", 2000)?.id, second.challenge.id);
  assert.equal(matchChallenge(first.challenge, { technicianId: "u_tech_x", badgeId: "bdg_1", code: first.code }, 2000), false, "the retired challenge no longer matches");
});

test("a different technician's challenge is untouched by issuing a new one", () => {
  const db = {};
  const a = issueChallenge(db, { technicianId: "u_tech_a", badgeId: "bdg_a", issuedBy: "u_hr", nowMs: 1000 });
  issueChallenge(db, { technicianId: "u_tech_b", badgeId: "bdg_b", issuedBy: "u_hr", nowMs: 1000 });
  assert.equal(a.challenge.revoked_at, null);
  assert.equal(matchChallenge(a.challenge, { technicianId: "u_tech_a", badgeId: "bdg_a", code: a.code }, 1500), true);
});

test("matchChallenge: happy path, wrong code, wrong badge, wrong technician", () => {
  const { challenge, code } = issueChallenge({}, { technicianId: "u_tech_x", badgeId: "bdg_1", issuedBy: "u_hr", nowMs: 1000 });
  assert.equal(matchChallenge(challenge, { technicianId: "u_tech_x", badgeId: "bdg_1", code }, 1500), true);
  assert.equal(matchChallenge(challenge, { technicianId: "u_tech_x", badgeId: "bdg_1", code: "0".repeat(64) }, 1500), false, "wrong code");
  assert.equal(matchChallenge(challenge, { technicianId: "u_tech_x", badgeId: "bdg_OTHER", code }, 1500), false, "wrong badge: binding enforced");
  assert.equal(matchChallenge(challenge, { technicianId: "u_tech_OTHER", badgeId: "bdg_1", code }, 1500), false, "wrong technician: binding enforced");
});

test("matchChallenge fails closed on expiry, revocation and replay", () => {
  const db = {};
  const { challenge, code } = issueChallenge(db, { technicianId: "u_tech_x", badgeId: "bdg_1", issuedBy: "u_hr", nowMs: 1000 });
  const expiresAtMs = Date.parse(challenge.expires_at);
  assert.equal(matchChallenge(challenge, { technicianId: "u_tech_x", badgeId: "bdg_1", code }, expiresAtMs + 1), false, "expired");
  assert.equal(isChallengeLive(challenge, expiresAtMs + 1), false);

  const { challenge: c2, code: code2 } = issueChallenge(db, { technicianId: "u_tech_y", badgeId: "bdg_2", issuedBy: "u_hr", nowMs: 1000 });
  revokeChallenge(c2, 1500, "revoked_by_issuer");
  assert.equal(matchChallenge(c2, { technicianId: "u_tech_y", badgeId: "bdg_2", code: code2 }, 1600), false, "revoked");

  const { challenge: c3, code: code3 } = issueChallenge(db, { technicianId: "u_tech_z", badgeId: "bdg_3", issuedBy: "u_hr", nowMs: 1000 });
  assert.equal(matchChallenge(c3, { technicianId: "u_tech_z", badgeId: "bdg_3", code: code3 }, 1500), true);
  consumeChallenge(c3, 1500);
  assert.equal(matchChallenge(c3, { technicianId: "u_tech_z", badgeId: "bdg_3", code: code3 }, 1600), false, "replay of a consumed challenge");
});

test("matchChallenge never throws and returns false when no challenge exists at all (dummy-hash path)", () => {
  assert.equal(matchChallenge(undefined, { technicianId: "u_ghost", badgeId: "bdg_ghost", code: "anything" }, 1000), false);
  assert.equal(matchChallenge(null, { technicianId: "u_ghost", badgeId: "bdg_ghost", code: "" }, 1000), false);
  assert.equal(matchChallenge(null, {}, 1000), false, "even with no technicianId/badgeId/code at all");
});

test("findChallengeById / findActiveChallenge return undefined, not throw, on an empty or missing collection", () => {
  assert.equal(findChallengeById({}, "nope"), undefined);
  assert.equal(findActiveChallenge({}, "u_tech_x", 1000), undefined);
});
