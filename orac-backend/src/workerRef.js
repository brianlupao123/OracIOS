// Stable worker display reference (the "Staff ID" printed on the card).
//
// Current format (Brian's decision, 14 Dec 2026): six digits, the 2-digit Africa/Harare ISSUE year followed by a
// 4-digit sequence. The first 2026 Staff ID is 260001; worker 100 is 260100. The sequence restarts each year
// (the first 2027 issue is 270001), proposed default pending Brian's confirmation. The number is sequential on
// purpose and is NOT a secret: the card QR code and the Technician's private PIN carry the security.
//
// Legacy format: ORW-XXXXXX (6 Crockford base32 characters, no I, L, O, U). Cards and records issued with it keep
// working; nothing here rewrites an existing reference. WORKER_REF_RE accepts both formats.
//
// Either way it is assigned once and never changed or reused. It is NOT a payroll key (users.employee_code), NOT
// the internal record id (users.id), NOT a Job Number and NOT the attendance PIN.
import { randomBytes } from "node:crypto";
import { isTechnicianRecord } from "./technicianProfiles.js";
import { APPROVED_EMPLOYEE_ROLES } from "./permissions.js";

const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const LEGACY_WORKER_REF_RE = /^ORW-[0-9A-HJKMNP-TV-Z]{6}$/;
// YY + 0001..9999. "260000" is never issued.
export const STAFF_NUMBER_RE = /^(\d{2})(?!0000)(\d{4})$/;
export const WORKER_REF_RE = /^(?:ORW-[0-9A-HJKMNP-TV-Z]{6}|\d{2}(?!0000)\d{4})$/;
export const STAFF_NUMBER_MAX_SEQUENCE = 9999;

const harareYear = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Harare", year: "numeric" });

// Two-digit Africa/Harare calendar year of the issue moment, e.g. "26".
export function staffNumberYear(nowMs = Date.now()) {
  return harareYear.format(new Date(nowMs)).slice(-2);
}

export function isValidWorkerRef(value) {
  return typeof value === "string" && WORKER_REF_RE.test(value);
}

// Printed-ID input as a Supervisor might type it: spaces and dashes inside a number are ignored, letters upper-cased.
export function normalizeTypedStaffId(raw) {
  if (typeof raw !== "string") return "";
  const text = raw.trim().toUpperCase();
  if (/^ORW[-\s]?[0-9A-Z]{6}$/.test(text)) return `ORW-${text.replace(/^ORW[-\s]?/, "")}`;
  const digits = text.replace(/[\s-]/g, "");
  return /^\d{6}$/.test(digits) ? digits : "";
}

// Legacy random generator. Kept for reference and its tests; no live flow mints ORW- references any more.
export function newWorkerRef(random = randomBytes) {
  const bytes = random(6);
  let out = "";
  for (let i = 0; i < 6; i += 1) out += B32[bytes[i] & 31];
  return `ORW-${out}`;
}

// Every reference ever used, including retired ones and former references kept as aliases, so none is reused.
function takenWorkerRefs(db) {
  const taken = new Set();
  for (const item of db?.users || []) {
    if (item.worker_ref) taken.add(item.worker_ref);
    for (const old of item.previous_worker_refs || []) taken.add(old);
  }
  for (const ref of db?.retired_worker_refs || []) taken.add(ref);
  return taken;
}

// Next Staff ID for the Harare year of nowMs. The last number issued per year is persisted in
// db.staff_number_sequences, so a number is never handed out twice even if a record is later removed, and the
// highest number already present is honoured too (data restored or entered before the counter existed).
//
// Concurrency and retries: the store saves the whole database under one write lock (persistenceMiddleware with
// SELECT ... FOR UPDATE), so two onboardings at the same moment run one after the other and the second sees the
// first one's counter. A save that fails is never written, so its retry allocates the same next number; a save that
// succeeded but whose answer was lost finds the reference already on the record (assignStaffId is a no-op).
export function allocateStaffNumber(db, nowMs = Date.now()) {
  const year = staffNumberYear(nowMs);
  const taken = takenWorkerRefs(db);
  let highest = 0;
  for (const ref of taken) {
    const match = STAFF_NUMBER_RE.exec(ref);
    if (match && match[1] === year) highest = Math.max(highest, Number(match[2]));
  }
  const sequences = db.staff_number_sequences && typeof db.staff_number_sequences === "object" ? db.staff_number_sequences : {};
  let next = Math.max(Number(sequences[year]) || 0, highest) + 1;
  while (taken.has(`${year}${String(next).padStart(4, "0")}`)) next += 1;
  if (next > STAFF_NUMBER_MAX_SEQUENCE) {
    throw Object.assign(new Error(`All Staff ID numbers for 20${year} are used. Ask Administration to agree a new range.`), { status: 409, code: "STAFF_ID_RANGE_EXHAUSTED" });
  }
  db.staff_number_sequences = { ...sequences, [year]: next };
  return `${year}${String(next).padStart(4, "0")}`;
}

// Assigns a worker_ref to a Technician user if it has none. Returns the reference (existing or new).
// Technician-only path kept for scripts/backfill-worker-refs.js; it now issues the same six-digit numbers.
export function assignWorkerRef(db, user, { nowMs = Date.now() } = {}) {
  if (!user || user.role !== "Technician") return null;
  if (isValidWorkerRef(user.worker_ref)) return user.worker_ref;
  user.worker_ref = allocateStaffNumber(db, nowMs);
  return user.worker_ref;
}

// Pure backfill used by scripts/backfill-worker-refs.js. Returns counts only;
// callers must not expose record IDs or references from this migration report.
export function backfillWorkerRefs(db, { nowMs = Date.now() } = {}) {
  const technicians = (db?.users || []).filter((user) => user.role === "Technician");
  const missing = technicians.filter((user) => !isValidWorkerRef(user.worker_ref));
  missing.forEach((user) => assignWorkerRef(db, user, { nowMs }));
  return { technicians: technicians.length, already_had: technicians.length - missing.length, assigned: missing.length };
}

// Named for the handoff report and tests only — NOT used for gating (see isStaffIdEligible
// below). Kept for backward reference to the second pass, where eligibility was limited to
// these two named roles; eligibility is now every approved employee role (see below).
export const STAFF_ID_ROLES = ["Technician", "Supervisor"];

// Every real ORAC employee role. Client Viewer is the one role in this system that is a
// customer portal account, never a staff record, and is deliberately the only role excluded.
// If a new customer-facing/portal role is ever added, it must be excluded here explicitly —
// this list is NOT "every role minus Client Viewer" computed automatically, so that adding a
// new role to the system can never silently grant it a Staff ID by omission.

// Whether a staff record should receive a Staff ID — driven by what the record IS, not by a
// hardcoded role list limited to one or two roles. isTechnicianRecord (technicianProfiles.js)
// already covers both a registered Technician user and a password-less artisan profile (no
// email, no login, kept in db.users with a worker_type) — the one documented ORAC concept of
// "staff without a login account" — and is checked first so that shape is covered even though
// its own `role` field may be null. Every other approved employee role is eligible too. Any
// customer-facing/portal role (Client Viewer) is never eligible, regardless of any other field.
export function isStaffIdEligible(user) {
  if (!user) return false;
  if (isTechnicianRecord(user)) return true;
  return APPROVED_EMPLOYEE_ROLES.includes(user.role);
}

// Assigns a Staff ID to any staff-eligible record that lacks one yet (see isStaffIdEligible).
// Same collision-checked generator and same "existing reference is never touched" rule as
// assignWorkerRef. Calling this twice for the same user (a retry, or an unrelated field edit)
// is a no-op the second time: idempotent by construction, since an existing valid ref is returned as-is.
// It never reads or writes employee_code — the legacy Technician payroll key is a separate field
// and is untouched by this function, so the two coexist regardless of call order.
export function assignStaffId(db, user, { nowMs = Date.now() } = {}) {
  if (!isStaffIdEligible(user)) return null;
  if (isValidWorkerRef(user.worker_ref)) return user.worker_ref;
  user.worker_ref = allocateStaffNumber(db, nowMs);
  return user.worker_ref;
}

// Pure backfill used by scripts/backfill-staff-ids.js — the broad, current-pass counterpart to
// backfillWorkerRefs above (which stays Technician-only for its own, earlier migration record).
// Covers every isStaffIdEligible record that has NO Staff ID yet, including existing staff who
// predate this feature and any login-less artisan profile. Existing ORW- references are kept.
// Returns counts only; callers must not expose record IDs or references from this migration report.
export function backfillStaffIds(db, { nowMs = Date.now() } = {}) {
  const eligible = (db?.users || []).filter((user) => isStaffIdEligible(user));
  const missing = eligible.filter((user) => !isValidWorkerRef(user.worker_ref));
  missing.forEach((user) => assignStaffId(db, user, { nowMs }));
  return { eligible: eligible.length, already_had: eligible.length - missing.length, assigned: missing.length };
}

// READ-ONLY preview of how existing staff would be numbered in the six-digit scheme. Nothing is written: the
// database (including db.staff_number_sequences) is left exactly as it was. Proposed order, pending Brian's
// confirmation: active staff first, then by account creation date, then name, then record id, so the order is
// stable between runs. Every eligible record gets one row:
//   keep             already has a six-digit Staff ID
//   assign           has no Staff ID yet (a backfill would give it this number; no card exists to reissue)
//   renumber_reissue has a legacy ORW- reference; applying would keep the old one as an alias and need a reissue
// Rows carry names and roles for the Admin screen only, never email, phone, national ID or payroll fields.
export function previewStaffNumbering(db, { nowMs = Date.now() } = {}) {
  const shadow = {
    users: (db?.users || []).map((user) => ({ worker_ref: user.worker_ref, previous_worker_refs: user.previous_worker_refs })),
    retired_worker_refs: db?.retired_worker_refs || [],
    staff_number_sequences: { ...(db?.staff_number_sequences || {}) }
  };
  const created = (user) => String(user.created_at || user.registered_at || "");
  const eligible = (db?.users || []).filter((user) => isStaffIdEligible(user));
  const ordered = [...eligible].sort((a, b) =>
    Number(b.is_active !== false) - Number(a.is_active !== false)
    || created(a).localeCompare(created(b))
    || String(a.name || "").localeCompare(String(b.name || ""))
    || String(a.id).localeCompare(String(b.id)));
  const cards = new Map((db?.staff_id_card_assets || []).map((row) => [row.user_id, row]));
  const rows = ordered.map((user) => {
    const current = isValidWorkerRef(user.worker_ref) ? user.worker_ref : null;
    const action = current && STAFF_NUMBER_RE.test(current) ? "keep" : current ? "renumber_reissue" : "assign";
    const proposed = action === "keep" ? current : allocateStaffNumber(shadow, nowMs);
    return {
      user_id: user.id,
      name: user.name || "",
      role: user.role || (user.worker_type ? "Technician" : ""),
      active: user.is_active !== false,
      current_staff_id: current,
      proposed_staff_id: proposed,
      card_issued: Boolean(cards.get(user.id)?.issued),
      action
    };
  });
  const count = (action) => rows.filter((row) => row.action === action).length;
  return {
    read_only: true,
    year: staffNumberYear(nowMs),
    order: "active first, then account creation date, then name",
    totals: { eligible: rows.length, keep: count("keep"), assign: count("assign"), renumber_reissue: count("renumber_reissue"),
      cards_to_reissue: rows.filter((row) => row.action === "renumber_reissue" && row.card_issued).length },
    rows
  };
}

// Reports pre-existing duplicate worker_ref values without changing anything. Used to check
// whether data predating this uniqueness guarantee already collided. Returns id lists only
// under each duplicated value so a caller can decide what to do; never used in a live response.
export function findDuplicateWorkerRefs(db) {
  const byRef = new Map();
  for (const user of db?.users || []) {
    if (typeof user.worker_ref !== "string" || !user.worker_ref) continue;
    if (!byRef.has(user.worker_ref)) byRef.set(user.worker_ref, []);
    byRef.get(user.worker_ref).push(user.id);
  }
  const duplicates = {};
  for (const [ref, ids] of byRef) if (ids.length > 1) duplicates[ref] = ids;
  return duplicates;
}
