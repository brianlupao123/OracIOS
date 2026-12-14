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
  return {
    photo_data_url: row?.photo_data_url || null,
    expires_on: row?.expires_on || null,
    attendance_enabled: row?.attendance_enabled === true
  };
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
  const fields = ["photo_data_url", "expires_on", "attendance_enabled"];
  if (!body || Object.keys(body).some(key => !fields.includes(key)) ||
      !Object.hasOwn(body, "photo_data_url") || !Object.hasOwn(body, "expires_on") ||
      photo === undefined || !validStaffCardExpiry(body.expires_on)) {
    return res.status(400).json({ success: false, message: "Choose a card photo using the photo field and enter a valid expiry date, or leave those fields blank." });
  }
  if (Object.hasOwn(body, "attendance_enabled") && typeof body.attendance_enabled !== "boolean") {
    return res.status(400).json({ success: false, message: "Choose whether to enable card attendance." });
  }
  const technician = target.role === "Technician";
  if (!technician && body.attendance_enabled === true) {
    return res.status(400).json({ success: false, message: "Card attendance is available for Technicians." });
  }
  const row = staffCardAssetsForWrite(req.db, target.id);
  const priorAttendance = row.attendance_enabled === true;
  const attendanceEnabled = technician && (body.attendance_enabled ?? priorAttendance);
  if (row.photo_data_url !== photo || row.expires_on !== body.expires_on || priorAttendance !== attendanceEnabled) {
    const before = { has_photo: !!row.photo_data_url, expires_on: row.expires_on, attendance_enabled: priorAttendance };
    row.photo_data_url = photo;
    row.expires_on = body.expires_on;
    row.attendance_enabled = attendanceEnabled;
    req.store.audit(req.db, actor, "user", target.id, "STAFF_CARD_SETTINGS_SAVED", before,
      { has_photo: !!row.photo_data_url, expires_on: row.expires_on, attendance_enabled: attendanceEnabled });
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
