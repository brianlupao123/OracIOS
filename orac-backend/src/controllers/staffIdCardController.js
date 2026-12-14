// HTTP handlers for the printable Staff ID Card.
//
// View permission (candidate decision — flagged in the handoff report, not a settled business
// rule): the staff member themselves, or anyone holding "manageUsers" — the same permission the
// Staff ID duplicate-checker endpoint is gated on, so this introduces no new permission concept.
// Issue/reissue is operator-only (manageUsers), same gate.
//
// Issue vs. reissue vs. view: viewing (getStaffIdCard / getStaffIdCardData) is a pure read and
// never writes anything. Issuing is idempotent on the record itself — the first call records a
// STAFF_ID_CARD_ISSUED event, every later call (regardless of Idempotency-Key) just confirms the
// card is issued. Reissuing is intentionally repeatable (each call without a key is a genuinely
// new printed instance, same as the prior pass) but is now also protected against a network-level
// retry of the SAME call via the Idempotency-Key mechanism already used for POST /api/leads
// (src/idempotency.js) — a replayed key returns the original response instead of reissuing again.
import { hasPermission, requirePermission } from "../permissions.js";
import { isStaffIdEligible, WORKER_REF_RE } from "../workerRef.js";
import { findStaffCardAssets, snapshotStaffCard, validStaffCardExpiry } from "../staffCardAssets.js";
import { decorateStaffCard } from "../staffCardPrint.js";
import {
  buildStaffIdCardModel, lastStaffIdCardIssueDate, renderStaffIdCardHtml,
  STAFF_ID_CARD_ISSUE_SCOPE, STAFF_ID_CARD_REISSUE_SCOPE, staffIdEventRequestHash
} from "../staffIdCard.js";
import {
  IDEMPOTENCY_COLLECTION, IDEMPOTENCY_REPLAY_HEADER, IDEMPOTENCY_TTL_MS,
  findActiveKey, pruneExpiredKeys, requestNowMs
} from "../idempotency.js";

function getActor(req) {
  return req.db.users.find((u) => u.id === req.user?.id && u.is_active !== false);
}

function findTarget(req) {
  return (req.db.users || []).find((u) => u.id === req.params.id);
}

function assertViewable(req, res, target) {
  const actor = getActor(req);
  if (!actor) { res.status(401).json({ success: false, message: "Authentication required." }); return null; }
  if (!target) { res.status(404).json({ success: false, message: "User not found." }); return null; }
  const isSelf = actor.id === target.id;
  if (!isSelf && !hasPermission(actor, "manageUsers")) {
    res.status(403).json({ success: false, message: `Role ${actor.role} cannot view this Staff ID card.` });
    return null;
  }
  return actor;
}

function readIssuedCard(req, res) {
  const target = findTarget(req);
  if (!assertViewable(req, res, target)) return null;
  if (!isStaffIdEligible(target)) {
    res.status(400).json({ success: false, message: "This role does not have a Staff ID card." });
    return null;
  }
  if (typeof target.worker_ref !== "string" || !WORKER_REF_RE.test(target.worker_ref)) {
    res.status(409).json({ success: false, message: "No Staff ID has been assigned to this record yet." });
    return null;
  }
  if (target.is_active === false) {
    res.status(409).json({ success: false, message: "This Staff ID card belongs to an inactive staff record." });
    return null;
  }
  const model = buildStaffIdCardModel(target);
  if (!model) {
    res.status(409).json({
      success: false, code: "STAFF_ID_CARD_NOT_ISSUED",
      message: "This Staff ID card is awaiting issue by an administrator."
    });
  }
  return model ? decorateStaffCard(model, findStaffCardAssets(req.db, target.id)?.issued) : null;
}

export const getStaffIdCard = (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const model = readIssuedCard(req, res);
  if (model) res.type("text/html").send(renderStaffIdCardHtml(model));
};

export const getStaffIdCardData = (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const model = readIssuedCard(req, res);
  if (model) res.json({ success: true, data: { ...model, print_html: renderStaffIdCardHtml(model) } });
};

function replayIfPresent(req, res, scope, userId) {
  const idempotencyKey = req.idempotencyKey;
  if (!idempotencyKey) return { idempotencyKey: null, requestHash: null, nowMs: requestNowMs(req) };
  const nowMs = requestNowMs(req);
  const requestHash = staffIdEventRequestHash(scope, userId);
  pruneExpiredKeys(req.db, nowMs);
  const existing = findActiveKey(req.db, scope, idempotencyKey, nowMs);
  if (existing) {
    if (existing.request_hash !== requestHash) {
      res.status(409).json({ success: false, code: "IDEMPOTENCY_KEY_CONFLICT", message: "This Idempotency-Key was already used for a different Staff ID card." });
      return { replayed: true };
    }
    res.setHeader(IDEMPOTENCY_REPLAY_HEADER, "true");
    res.status(existing.status_code).json({ ...existing.response, idempotent_replay: true });
    return { replayed: true };
  }
  return { idempotencyKey, requestHash, nowMs };
}

function storeKeyRecord(req, { scope, idempotencyKey, requestHash, userId, statusCode, response, nowMs }) {
  if (!idempotencyKey) return;
  req.db[IDEMPOTENCY_COLLECTION] = Array.isArray(req.db[IDEMPOTENCY_COLLECTION]) ? req.db[IDEMPOTENCY_COLLECTION] : [];
  req.db[IDEMPOTENCY_COLLECTION].push({
    scope, key: idempotencyKey, request_hash: requestHash, user_id: userId,
    status_code: statusCode, response: structuredClone(response),
    created_at: new Date(nowMs).toISOString(), expires_at: new Date(nowMs + IDEMPOTENCY_TTL_MS).toISOString()
  });
}

function validateIssueSettings(req, res, target, gate) {
  if (target.is_active === false) {
    res.status(409).json({ success: false, message: "Activate the staff record before issuing a card." });
    return true;
  }
  const expiry = findStaffCardAssets(req.db, target.id)?.expires_on ?? null;
  if (!validStaffCardExpiry(expiry, new Date(gate.nowMs))) {
    res.status(409).json({ success: false, message: "Update the card expiry before issuing this card." });
    return true;
  }
  return false;
}

export const postIssueStaffIdCard = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "manageUsers");
  const target = findTarget(req);
  if (!target) return res.status(404).json({ success: false, message: "User not found." });
  if (!isStaffIdEligible(target)) {
    return res.status(400).json({ success: false, message: "This role does not have a Staff ID card." });
  }
  if (typeof target.worker_ref !== "string" || !WORKER_REF_RE.test(target.worker_ref)) {
    return res.status(409).json({ success: false, message: "No Staff ID has been assigned to this record yet." });
  }

  const gate = replayIfPresent(req, res, STAFF_ID_CARD_ISSUE_SCOPE, target.id);
  if (gate.replayed) return;

  // Idempotent on the record itself, independent of whether a key was sent: the first issue
  // ever for this card records the event, every later call just confirms it.
  if (!lastStaffIdCardIssueDate(target)) {
    const blocked = validateIssueSettings(req, res, target, gate);
    if (blocked) return;
    snapshotStaffCard(req.db, target.id, gate.nowMs);
    const before = { worker_ref: target.worker_ref, staff_id_card_issued_at: null };
    target.staff_id_card_issued_at = new Date(gate.nowMs).toISOString();
    target.staff_id_card_last_issued_at = target.staff_id_card_issued_at;
    req.store.audit(req.db, actor, "user", target.id, "STAFF_ID_CARD_ISSUED", before, {
      worker_ref: target.worker_ref,
      staff_id_card_issued_at: target.staff_id_card_issued_at,
      staff_id_card_last_issued_at: target.staff_id_card_last_issued_at
    });
  }

  const response = {
    success: true,
    data: {
      id: target.id,
      worker_ref: target.worker_ref,
      staff_id_card_issued_at: target.staff_id_card_issued_at || null,
      staff_id_card_last_issued_at: lastStaffIdCardIssueDate(target),
      staff_id_card_reissue_count: target.staff_id_card_reissue_count || 0
    }
  };
  storeKeyRecord(req, { scope: STAFF_ID_CARD_ISSUE_SCOPE, idempotencyKey: gate.idempotencyKey, requestHash: gate.requestHash, userId: target.id, statusCode: 200, response, nowMs: gate.nowMs });
  res.status(200).json(response);
};

export const postReissueStaffIdCard = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "manageUsers");
  const target = findTarget(req);
  if (!target) return res.status(404).json({ success: false, message: "User not found." });
  if (!isStaffIdEligible(target)) {
    return res.status(400).json({ success: false, message: "This role does not have a Staff ID card." });
  }
  if (typeof target.worker_ref !== "string" || !WORKER_REF_RE.test(target.worker_ref)) {
    return res.status(409).json({ success: false, message: "No Staff ID has been assigned to this record yet." });
  }

  if (!lastStaffIdCardIssueDate(target)) {
    return res.status(409).json({
      success: false, code: "STAFF_ID_CARD_NOT_ISSUED",
      message: "Issue this Staff ID card before reissuing it."
    });
  }

  const gate = replayIfPresent(req, res, STAFF_ID_CARD_REISSUE_SCOPE, target.id);
  if (gate.replayed) return;

  // A reissue is a new printed instance of the SAME Staff ID — it never regenerates worker_ref.
  // Without a key this still increments every call (unchanged from the prior pass: a genuinely
  // repeated admin action is a genuinely new reissue); with a key, a retry of this exact call
  // is replayed above instead of reaching here a second time.
  if (validateIssueSettings(req, res, target, gate)) return;
  snapshotStaffCard(req.db, target.id, gate.nowMs);
  const before = { worker_ref: target.worker_ref, staff_id_card_reissue_count: target.staff_id_card_reissue_count || 0 };
  target.staff_id_card_reissue_count = (target.staff_id_card_reissue_count || 0) + 1;
  target.staff_id_card_last_issued_at = new Date(gate.nowMs).toISOString();
  req.store.audit(req.db, actor, "user", target.id, "STAFF_ID_CARD_REISSUED", before, {
    worker_ref: target.worker_ref,
    staff_id_card_reissue_count: target.staff_id_card_reissue_count,
    staff_id_card_last_issued_at: target.staff_id_card_last_issued_at
  });

  const response = {
    success: true,
    data: {
      id: target.id,
      worker_ref: target.worker_ref,
      staff_id_card_reissue_count: target.staff_id_card_reissue_count,
      staff_id_card_last_issued_at: target.staff_id_card_last_issued_at
    }
  };
  storeKeyRecord(req, { scope: STAFF_ID_CARD_REISSUE_SCOPE, idempotencyKey: gate.idempotencyKey, requestHash: gate.requestHash, userId: target.id, statusCode: 200, response, nowMs: gate.nowMs });
  res.status(200).json(response);
};
