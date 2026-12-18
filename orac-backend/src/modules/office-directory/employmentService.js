// Scoped HR employment records. Personal values (employment_type, hr_note) appear only in the HR/Admin view;
// audit entries record WHICH fields changed, never their content.
import { EMPLOYMENT_STATUSES, EMPLOYMENT_TYPES, KEYS, LIMITS, col, cleanText, done, fail, isIsoDate, list, overlaps } from "./model.js";
import { resolveStaff } from "./directoryService.js";

export const employmentById = (db, id) => list(db, KEYS.employment).find((e) => e.id === id) || null;

function parse(input, { partial }) {
  const out = {};
  if (!partial || input?.starts_on !== undefined) {
    if (!isIsoDate(input?.starts_on)) return fail(400, "INVALID_DATE", "Start date must be a real date in YYYY-MM-DD form.");
    out.starts_on = input.starts_on;
  }
  if (input?.ends_on !== undefined) {
    if (input.ends_on !== null && !isIsoDate(input.ends_on)) return fail(400, "INVALID_DATE", "End date must be a real date in YYYY-MM-DD form, or empty.");
    out.ends_on = input.ends_on;
  }
  if (!partial || input?.status !== undefined) {
    if (!EMPLOYMENT_STATUSES.includes(input?.status)) return fail(400, "INVALID_STATUS", `Status must be one of: ${EMPLOYMENT_STATUSES.join(", ")}.`);
    out.status = input.status;
  }
  if (input?.employment_type !== undefined) {
    if (input.employment_type !== null && !EMPLOYMENT_TYPES.includes(input.employment_type)) return fail(400, "INVALID_TYPE", `Employment type must be one of: ${EMPLOYMENT_TYPES.join(", ")}.`);
    out.employment_type = input.employment_type;
  }
  if (input?.hr_note !== undefined) {
    const n = cleanText(input.hr_note, { label: "HR note", max: LIMITS.hrNote });
    if (!n.ok) return fail(400, "INVALID_NOTE", n.message);
    out.hr_note = n.value;
  }
  return { ok: true, value: out };
}
function consistency(r) {
  if (r.ends_on != null && r.ends_on < r.starts_on) return fail(400, "INVALID_DATE", "The end date cannot be before the start date.");
  if (r.status === "ended" && r.ends_on == null) return fail(400, "END_DATE_REQUIRED", "An ended employment record needs an end date.");
  return null;
}
const clashWith = (db, record, exceptId) => list(db, KEYS.employment).some((e) => e.id !== exceptId && e.user_id === record.user_id && overlaps(e, record));
const auditShape = (e) => ({ id: e.id, user_id: e.user_id, starts_on: e.starts_on, ends_on: e.ends_on ?? null, status: e.status });

export function createEmployment(ctx, input) {
  const staff = resolveStaff(ctx, input, { eligible: ctx.isStaffEligible || ((u) => Boolean(u)) });
  if (!staff.ok) return staff;
  const p = parse(input, { partial: false });
  if (!p.ok) return p;
  const record = { id: ctx.newId("emp"), user_id: staff.user.id, starts_on: p.value.starts_on, ends_on: p.value.ends_on ?? null, status: p.value.status,
    employment_type: p.value.employment_type ?? null, hr_note: p.value.hr_note ?? null,
    created_at: ctx.nowIso, created_by: ctx.actor.id, updated_at: ctx.nowIso, updated_by: ctx.actor.id };
  const bad = consistency(record);
  if (bad) return bad;
  if (clashWith(ctx.db, record, null)) return fail(409, "EMPLOYMENT_OVERLAP", "This person already has an employment record covering part of those dates. Update that record instead.");
  col(ctx.db, KEYS.employment).push(record);
  return done(record, { audit: [{ entity: "staff_employment", id: record.id, action: "STAFF_EMPLOYMENT_CREATED", before: null, after: auditShape(record) }] });
}
export function updateEmployment(ctx, id, patch) {
  const record = employmentById(ctx.db, id);
  if (!record) return fail(404, "EMPLOYMENT_NOT_FOUND", "Employment record not found.");
  const p = parse(patch, { partial: true });
  if (!p.ok) return p;
  const merged = { ...record, ...p.value };
  const bad = consistency(merged);
  if (bad) return bad;
  const fields = Object.keys(p.value).filter((k) => p.value[k] !== record[k]);
  if (!fields.length) return done(record);
  if (clashWith(ctx.db, merged, id)) return fail(409, "EMPLOYMENT_OVERLAP", "Those dates overlap another employment record for this person.");
  const before = auditShape(record);
  Object.assign(record, p.value, { updated_at: ctx.nowIso, updated_by: ctx.actor.id });
  return done(record, { audit: [{ entity: "staff_employment", id, action: "STAFF_EMPLOYMENT_UPDATED", before, after: { ...auditShape(record), fields_changed: fields } }] });
}
export function employmentView(db, e) {
  const user = list(db, "users").find((u) => u.id === e.user_id);
  return { id: e.id, user_id: e.user_id, name: user?.name ?? null, staff_id: user?.worker_ref ?? null, starts_on: e.starts_on, ends_on: e.ends_on ?? null,
    status: e.status, employment_type: e.employment_type ?? null, hr_note: e.hr_note ?? null };
}
export function listEmployment(db, { userId = "", status = "" } = {}) {
  return list(db, KEYS.employment).filter((e) => (!userId || e.user_id === userId) && (!status || e.status === status))
    .sort((a, b) => b.starts_on.localeCompare(a.starts_on) || a.id.localeCompare(b.id)).map((e) => employmentView(db, e));
}
