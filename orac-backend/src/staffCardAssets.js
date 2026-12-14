import { randomBytes } from "node:crypto";
import { isStaffIdEligible } from "./workerRef.js";
import { ATTENDANCE_POLICY } from "./attendance/policy.js";

const PHOTO_PREFIX = "data:image/jpeg;base64,";
const MAX_PHOTO_CHARS = 180_000;
const MAX_PHOTO_EDGE = 720;
export const STAFF_CARD_CODE = /^SID1-[0-9A-F]{20}$/;
const harareDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Harare", year: "numeric", month: "2-digit", day: "2-digit" });

export function staffCardDay(now = new Date()) {
  const parts = Object.fromEntries(harareDay.formatToParts(now).map(part => [part.type, part.value]));
  return [parts.year, parts.month, parts.day].join("-");
}

export function validStaffCardExpiry(date, now = new Date()) {
  if (date === null) return true;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const value = new Date(date + "T00:00:00Z");
  return Number.isFinite(+value) && value.toISOString().slice(0, 10) === date && date >= staffCardDay(now);
}

// Canvas emits baseline JPEG and some browsers add an ICC profile. Keep image
// segments and JFIF only. Reject EXIF, comments and other file types.
export function normalizeStaffCardPhoto(value) {
  if (value === null) return null;
  if (typeof value !== "string" || value.length > MAX_PHOTO_CHARS || !value.startsWith(PHOTO_PREFIX)) return undefined;
  const encoded = value.slice(PHOTO_PREFIX.length);
  if (encoded.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return undefined;
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length < 20 || bytes.toString("base64") !== encoded || bytes.readUInt16BE(0) !== 0xffd8 ||
      bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return undefined;
  const segments = [bytes.subarray(0, 2)];
  let hasFrame = false;
  for (let offset = 2; offset + 4 <= bytes.length;) {
    if (bytes[offset] !== 0xff) return undefined;
    const marker = bytes[offset + 1];
    const length = bytes.readUInt16BE(offset + 2);
    const end = offset + 2 + length;
    if (length < 2 || end > bytes.length - 2) return undefined;
    if (marker === 0xc0) {
      if (length < 8 || hasFrame || bytes[offset + 4] !== 8) return undefined;
      const height = bytes.readUInt16BE(offset + 5);
      const width = bytes.readUInt16BE(offset + 7);
      if (!height || !width || Math.max(height, width) > MAX_PHOTO_EDGE) return undefined;
      hasFrame = true;
    } else if (marker === 0xe0) {
      if (length !== 16 || bytes.toString("ascii", offset + 4, offset + 9) !== "JFIF\0" ||
          bytes[offset + 16] || bytes[offset + 17]) return undefined;
    } else if (marker === 0xe2 && length >= 16 &&
        bytes.toString("ascii", offset + 4, offset + 16) === "ICC_PROFILE\0") {
      offset = end;
      continue;
    } else if (marker === 0xda) {
      if (!hasFrame || length < 6 || end + 1 >= bytes.length - 2) return undefined;
      for (let i = end; i < bytes.length - 2; i += 1) {
        if (bytes[i] !== 0xff) continue;
        const next = bytes[++i];
        if (next !== 0 && !(next >= 0xd0 && next <= 0xd7)) return undefined;
      }
      segments.push(bytes.subarray(offset));
      return PHOTO_PREFIX + Buffer.concat(segments).toString("base64");
    } else if (![0xc4, 0xdb, 0xdd].includes(marker)) {
      return undefined;
    }
    segments.push(bytes.subarray(offset, end));
    offset = end;
  }
  return undefined;
}

export function findStaffCardAssets(db, id) {
  return (db.staff_id_card_assets || []).find(row => row.user_id === id);
}

export function staffCardAssetsForWrite(db, id) {
  const existing = findStaffCardAssets(db, id);
  if (existing) return existing;
  const row = { user_id: id, photo_data_url: null, expires_on: null, issued: null, superseded_codes: [] };
  (db.staff_id_card_assets ||= []).push(row);
  return row;
}

function staffCardIdentity(user) {
  return {
    name: user.name || "",
    role: user.role || (user.worker_type ? "Technician" : ""),
    trade: user.trade || null
  };
}

export function snapshotStaffCard(db, id, nowMs = Date.now()) {
  const card = staffCardAssetsForWrite(db, id);
  if (card.issued) card.superseded_codes.push(card.issued.code);
  const user = db.users.find(user => user.id === id);
  const attendanceEnabled = user.role === "Technician" && card.attendance_enabled === true;
  const attendanceExpiryMs = nowMs + ATTENDANCE_POLICY.badge_default_valid_days * 86_400_000;
  card.issued = {
    code: "SID1-" + randomBytes(10).toString("hex").toUpperCase(),
    photo_data_url: card.photo_data_url,
    expires_on: card.expires_on,
    attendance_expires_at: attendanceEnabled ? new Date(attendanceExpiryMs).toISOString() : null,
    identity: staffCardIdentity(user)
  };
}

export function staffCardVerificationStatus(db, code, now = new Date()) {
  for (const row of db.staff_id_card_assets || []) {
    if (row.superseded_codes.includes(code)) return "Superseded";
    if (row.issued?.code !== code) continue;
    const user = db.users.find(candidate => candidate.id === row.user_id);
    if (!user || user.is_active === false || !isStaffIdEligible(user)) return "Void";
    return row.issued.expires_on && row.issued.expires_on < staffCardDay(now) ? "Expired" : "Valid";
  }
  return "Unknown";
}
