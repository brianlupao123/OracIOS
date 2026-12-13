// Stable worker display reference.
//
// ORW-XXXXXX: 6 Crockford base32 characters (30 random bits; no I, L, O, U), assigned once to every
// Technician record (portal account or accountless artisan profile) and never changed or reused.
// It is the reference printed on worker ID cards, certificate registers and profile prints.
// It is NOT a payroll key (that is users.employee_code) and NOT the internal record id (users.id),
// and it carries no meaning, so printing it reveals nothing about pay, identity documents or sequence.
import { randomBytes } from "node:crypto";
import { isTechnicianRecord } from "./technicianProfiles.js";
import { roles } from "./permissions.js";

const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const WORKER_REF_RE = /^ORW-[0-9A-HJKMNP-TV-Z]{6}$/;

export function newWorkerRef(random = randomBytes) {
  const bytes = random(6);
  let out = "";
  for (let i = 0; i < 6; i += 1) out += B32[bytes[i] & 31];
  return `ORW-${out}`;
}

// Assigns a worker_ref to a Technician user if it has none. Returns the reference (existing or new).
// Uniqueness is checked against every user, active or not, so a reference is never reused.
export function assignWorkerRef(db, user, random = randomBytes) {
  if (!user || user.role !== "Technician") return null;
  if (typeof user.worker_ref === "string" && WORKER_REF_RE.test(user.worker_ref)) return user.worker_ref;
  const taken = new Set((db?.users || []).map((item) => item.worker_ref).filter(Boolean));
  for (const ref of db?.retired_worker_refs || []) taken.add(ref);
  let ref;
  let attempts = 0;
  do {
    ref = newWorkerRef(random);
    attempts += 1;
    if (attempts > 1000) throw new Error("Could not allocate a unique worker reference.");
  } while (taken.has(ref));
  user.worker_ref = ref;
  return ref;
}

// Pure backfill used by scripts/backfill-worker-refs.js. Returns counts only;
// callers must not expose record IDs or references from this migration report.
export function backfillWorkerRefs(db, random = randomBytes) {
  const technicians = (db?.users || []).filter((user) => user.role === "Technician");
  const missing = technicians.filter((user) => !(typeof user.worker_ref === "string" && WORKER_REF_RE.test(user.worker_ref)));
  missing.forEach((user) => assignWorkerRef(db, user, random));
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
const APPROVED_EMPLOYEE_ROLES = [
  roles.ADMIN, roles.MANAGEMENT, roles.SALES, roles.OPERATIONS, roles.TECHNICIAN, roles.SUPERVISOR,
  roles.FINANCE, roles.PROCUREMENT, roles.FLEET, roles.HSE, roles.HR
];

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
export function assignStaffId(db, user, random = randomBytes) {
  if (!isStaffIdEligible(user)) return null;
  if (typeof user.worker_ref === "string" && WORKER_REF_RE.test(user.worker_ref)) return user.worker_ref;
  const taken = new Set((db?.users || []).map((item) => item.worker_ref).filter(Boolean));
  for (const ref of db?.retired_worker_refs || []) taken.add(ref);
  let ref;
  let attempts = 0;
  do {
    ref = newWorkerRef(random);
    attempts += 1;
    if (attempts > 1000) throw new Error("Could not allocate a unique staff reference.");
  } while (taken.has(ref));
  user.worker_ref = ref;
  return ref;
}

// Pure backfill used by scripts/backfill-staff-ids.js — the broad, current-pass counterpart to
// backfillWorkerRefs above (which stays Technician-only and is left as-is for its own, earlier
// migration record). Covers every isStaffIdEligible record, including existing staff who
// predate this feature and any login-less artisan profile. Returns counts only; callers must
// not expose record IDs or references from this migration report.
export function backfillStaffIds(db, random = randomBytes) {
  const eligible = (db?.users || []).filter((user) => isStaffIdEligible(user));
  const missing = eligible.filter((user) => !(typeof user.worker_ref === "string" && WORKER_REF_RE.test(user.worker_ref)));
  missing.forEach((user) => assignStaffId(db, user, random));
  return { eligible: eligible.length, already_had: eligible.length - missing.length, assigned: missing.length };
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
