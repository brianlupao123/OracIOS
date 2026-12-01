import { randomBytes, createHash, timingSafeEqual } from "node:crypto";

// Accountless-worker PIN-enrolment challenge (U1 approved policy, 1 December 2026).
//
// Reuses the exact setupTokens.js/accountTokens.js shape rather than inventing new cryptography: 256 bits from
// crypto.randomBytes, only a SHA-256 digest stored (the raw code exists only in the single response that hands
// it to the issuing HR/Operations user), single-use, short TTL, and issuing a new one retires any prior unused
// one for the same technician. SHA-256 is appropriate here -- as accountTokens.js's own comment says -- because
// the input is a high-entropy random value, not a human-chosen secret (that is what pin.js's bcrypt treatment
// is for). The challenge is additionally bound to the one badge active at issue time, so a different or
// reissued badge cannot redeem it. The raw code and the PIN chosen with it are never stored, logged or audited.
const CHALLENGE_TTL_MS = 15 * 60 * 1000; // approved policy point 3: 15 minutes from issue

const sha256Hex = (value) => createHash("sha256").update(String(value), "utf8").digest("hex");

export function ensureEnrolmentCollection(db) {
  if (!Array.isArray(db.attendance_pin_enrolment_challenges)) db.attendance_pin_enrolment_challenges = [];
}

// At most one LIVE challenge per technician: issuing a fresh one immediately retires any prior
// unconsumed, unrevoked, unexpired one -- the same replacement behaviour as issueSetupToken.
export function issueChallenge(db, { technicianId, badgeId, issuedBy, nowMs }) {
  ensureEnrolmentCollection(db);
  const nowIso = new Date(nowMs).toISOString();
  for (const row of db.attendance_pin_enrolment_challenges) {
    if (row.technician_id === technicianId && !row.consumed_at && !row.revoked_at && Date.parse(row.expires_at) > nowMs) {
      row.revoked_at = nowIso;
      row.revoked_reason = "superseded_by_reissue";
    }
  }
  const code = randomBytes(32).toString("hex");
  const challenge = {
    id: `pec_${randomBytes(12).toString("base64url")}`,
    technician_id: technicianId,
    badge_id: badgeId,
    challenge_hash: sha256Hex(code),
    issued_by: issuedBy,
    issued_at: nowIso,
    expires_at: new Date(nowMs + CHALLENGE_TTL_MS).toISOString(),
    consumed_at: null,
    revoked_at: null,
    revoked_reason: null
  };
  db.attendance_pin_enrolment_challenges.push(challenge);
  return { challenge, code };
}

export function findChallengeById(db, id) {
  return (db.attendance_pin_enrolment_challenges || []).find((row) => row.id === id);
}

export function findActiveChallenge(db, technicianId, nowMs) {
  return (db.attendance_pin_enrolment_challenges || []).find((row) =>
    row.technician_id === technicianId && !row.consumed_at && !row.revoked_at && Date.parse(row.expires_at) > nowMs);
}

export function isChallengeLive(challenge, nowMs) {
  return Boolean(challenge) && !challenge.consumed_at && !challenge.revoked_at && Date.parse(challenge.expires_at) > nowMs;
}

export function revokeChallenge(challenge, nowMs, reason = "revoked_by_issuer") {
  challenge.revoked_at = new Date(nowMs).toISOString();
  challenge.revoked_reason = reason;
}

export function consumeChallenge(challenge, nowMs) {
  challenge.consumed_at = new Date(nowMs).toISOString();
}

// Uniform-failure comparison: a SHA-256 digest comparison runs whether or not a live challenge was found (a
// dummy hash stands in for "no such challenge"), so response cost does not by itself reveal which of
// expired / revoked / already-consumed / wrong badge / wrong code / no challenge at all was the cause. This
// mirrors pin.js's verifyPin dummy-hash discipline, adapted to a digest comparison since the input here is a
// high-entropy code rather than a bcrypt-hashed human PIN.
let dummyHash;
function getDummyHash() {
  if (!dummyHash) dummyHash = sha256Hex("no-such-enrolment-challenge");
  return dummyHash;
}

export function matchChallenge(challenge, { technicianId, badgeId, code }, nowMs) {
  const providedHash = sha256Hex(typeof code === "string" ? code : "");
  const expectedHex = challenge?.challenge_hash || getDummyHash();
  const expected = Buffer.from(expectedHex, "hex");
  const actual = Buffer.from(providedHash, "hex");
  const hashOk = expected.length === actual.length && timingSafeEqual(expected, actual);
  const bindingOk = Boolean(challenge) && challenge.technician_id === technicianId && challenge.badge_id === badgeId;
  return hashOk && bindingOk && isChallengeLive(challenge, nowMs);
}

// The ONLY shape of a challenge that ever leaves the server (issue response, audit payloads, list views).
// No challenge_hash, and the raw code is returned once, separately, only by issueChallenge's caller.
export function challengeView(challenge) {
  return {
    id: challenge.id,
    technician_id: challenge.technician_id,
    badge_id: challenge.badge_id,
    issued_by: challenge.issued_by,
    issued_at: challenge.issued_at,
    expires_at: challenge.expires_at,
    consumed_at: challenge.consumed_at,
    revoked_at: challenge.revoked_at,
    revoked_reason: challenge.revoked_reason
  };
}
