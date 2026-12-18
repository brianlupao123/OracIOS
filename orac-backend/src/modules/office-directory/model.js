// Office & Staff directory: constants, date helpers and collection access. Pure: no Express, store or I/O.
// Dates are date-only ISO strings (YYYY-MM-DD) on the Africa/Harare calendar.
export const KEYS = Object.freeze({
  offices: "offices",
  activities: "office_activities",
  appointments: "office_appointments",
  employment: "staff_employment_records",
  imports: "office_import_batches"
});
export const EMPLOYMENT_STATUSES = Object.freeze(["active", "on_leave", "suspended", "ended"]);
export const ACCESS_STATUSES = Object.freeze(["active", "on_leave"]);
export const EMPLOYMENT_TYPES = Object.freeze(["permanent", "contractor"]);
export const LIMITS = Object.freeze({ name: 120, code: 24, description: 500, title: 80, hrNote: 500, importRows: 200 });

export const col = (db, key) => (Array.isArray(db[key]) ? db[key] : (db[key] = []));
export const list = (db, key) => (Array.isArray(db?.[key]) ? db[key] : []);

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
export function isIsoDate(value) {
  if (typeof value !== "string") return false;
  const m = ISO.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1990 || y > 2999) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}
const harare = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Harare", year: "numeric", month: "2-digit", day: "2-digit" });
export const harareToday = (nowMs = Date.now()) => harare.format(new Date(nowMs));
export function shiftDay(iso, days) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
const FAR = "9999-12-31";
export const covers = (range, day) => range.starts_on <= day && (range.ends_on == null || day <= range.ends_on);
export const overlaps = (a, b) => a.starts_on <= (b.ends_on ?? FAR) && b.starts_on <= (a.ends_on ?? FAR);
export const nameKey = (value) => String(value ?? "").toLowerCase().replace(/\s+/g, " ").trim();

export const fail = (status, code, message) => ({ ok: false, status, code, message });
export const done = (value, extra = {}) => ({ ok: true, value, audit: [], warnings: [], ...extra });

const CONTROL = /[\u0000-\u001f\u007f]/;
export function cleanText(value, { label, max, required = false }) {
  if (value === undefined || value === null || value === "") {
    return required ? { ok: false, message: `${label} is required.` } : { ok: true, value: null };
  }
  if (typeof value !== "string") return { ok: false, message: `${label} must be text.` };
  const text = value.trim().replace(/\s+/g, " ");
  if (!text) return required ? { ok: false, message: `${label} is required.` } : { ok: true, value: null };
  if (CONTROL.test(text)) return { ok: false, message: `${label} contains characters that are not allowed.` };
  if (text.length > max) return { ok: false, message: `${label} must be ${max} characters or fewer.` };
  return { ok: true, value: text };
}
