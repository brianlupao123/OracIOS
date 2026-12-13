import { requirePermission } from "../permissions.js";
import { isStaffIdEligible, WORKER_REF_RE } from "../workerRef.js";
import {
  findStaffCardAssets, staffCardAssetsForWrite, staffCardVerificationStatus,
  STAFF_CARD_CODE, validStaffCardExpiry, normalizeStaffCardPhoto
} from "../staffCardAssets.js";

function adminActor(req, res, permission = "manageUsers") {
  res.setHeader("Cache-Control", "no-store");
  const actor = req.db.users.find(user => user.id === req.user?.id && user.is_active !== false);
  requirePermission(actor, permission);
  return actor;
}

function cardTarget(req, res) {
  const target = req.db.users.find(user => user.id === req.params.id);
  if (!target) res.status(404).json({ success: false, message: "Staff record not found." });
  else if (!isStaffIdEligible(target) || !WORKER_REF_RE.test(target.worker_ref || "")) {
    res.status(409).json({ success: false, message: "Assign a Staff ID before setting up the card." });
  } else return target;
  return null;
}

function settings(row) {
  return { photo_data_url: row?.photo_data_url || null, expires_on: row?.expires_on || null };
}

export function getStaffCardSettings(req, res) {
  adminActor(req, res);
  const target = cardTarget(req, res);
  if (target) res.json({ success: true, data: settings(findStaffCardAssets(req.db, target.id)) });
}

export function saveStaffCardSettings(req, res) {
  const actor = adminActor(req, res);
  const target = cardTarget(req, res);
  if (!target) return;
  const body = req.body;
  const photo = normalizeStaffCardPhoto(body?.photo_data_url);
  if (!body || Object.keys(body).length !== 2 || !Object.hasOwn(body, "photo_data_url") ||
      !Object.hasOwn(body, "expires_on") || photo === undefined ||
      !validStaffCardExpiry(body.expires_on)) {
    return res.status(400).json({ success: false, message: "Choose a card photo using the photo field and enter a valid expiry date, or leave those fields blank." });
  }
  const row = staffCardAssetsForWrite(req.db, target.id);
  if (row.photo_data_url !== photo || row.expires_on !== body.expires_on) {
    const before = { has_photo: !!row.photo_data_url, expires_on: row.expires_on };
    row.photo_data_url = photo;
    row.expires_on = body.expires_on;
    req.store.audit(req.db, actor, "user", target.id, "STAFF_CARD_SETTINGS_SAVED", before,
      { has_photo: !!row.photo_data_url, expires_on: row.expires_on });
  }
  return res.json({ success: true, data: settings(row) });
}

export function verifyStaffCard(req, res) {
  adminActor(req, res);
  const raw = req.body?.code;
  const code = typeof raw === "string" && raw.length <= 40 ? raw.trim().toUpperCase() : "";
  if (!STAFF_CARD_CODE.test(code)) {
    return res.status(400).json({ success: false, message: "Use the verification code on the back of an ORAC Staff ID Card." });
  }
  return res.json({ success: true, data: { status: staffCardVerificationStatus(req.db, code) } });
}
