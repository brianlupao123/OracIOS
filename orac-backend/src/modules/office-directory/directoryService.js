// Office / activity / appointment rules. Pure over `db`; each validates fully BEFORE it mutates and returns
// { ok, value, audit:[{entity,id,action,before,after}], warnings } or { ok:false, status, code, message }.
// ctx = { db, newId(prefix), nowIso, today, actor, normaliseStaffId(raw) }
import { APPROVED_EMPLOYEE_ROLES } from "../../permissions.js";
import { KEYS, LIMITS, col, list, cleanText, done, fail, isIsoDate, nameKey, overlaps, covers, shiftDay } from "./model.js";

const CODE = /^[A-Z0-9][A-Z0-9_-]*$/;
const loginEligible = (user) => Boolean(user?.is_active) && APPROVED_EMPLOYEE_ROLES.includes(user.role);
const snap = (o) => ({ ...o });

// Existing user + Staff ID only. No second identity is created.
export function resolveStaff(ctx, input, { eligible = loginEligible } = {}) {
  const users = list(ctx.db, "users");
  const hasId = typeof input?.user_id === "string" && input.user_id !== "";
  const rawRef = input?.staff_id;
  const hasRef = rawRef !== undefined && rawRef !== null && rawRef !== "";
  if (!hasId && !hasRef) return fail(400, "STAFF_REQUIRED", "Choose the staff member by user id or Staff ID.");
  let byId = null; let byRef = null;
  if (hasId) {
    byId = users.find((u) => u.id === input.user_id) || null;
    if (!byId) return fail(404, "STAFF_NOT_FOUND", "Staff member not found.");
  }
  if (hasRef) {
    const ref = ctx.normaliseStaffId(String(rawRef));
    if (!ref) return fail(400, "INVALID_STAFF_ID", "That is not a valid Staff ID.");
    byRef = users.find((u) => u.worker_ref === ref || (Array.isArray(u.previous_worker_refs) && u.previous_worker_refs.includes(ref))) || null;
    if (!byRef) return fail(404, "STAFF_NOT_FOUND", "Staff member not found.");
  }
  if (byId && byRef && byId.id !== byRef.id) return fail(400, "STAFF_MISMATCH", "The user id and Staff ID belong to different people.");
  const user = byId || byRef;
  if (!eligible(user)) return fail(409, "STAFF_NOT_ELIGIBLE", "That person does not hold an active staff account.");
  return { ok: true, user };
}

// ------------------------------------------------------------ offices
function parseOffice(input, { partial }) {
  const out = {};
  if (!partial || input?.name !== undefined) {
    const name = cleanText(input?.name, { label: "Office name", max: LIMITS.name, required: true });
    if (!name.ok) return fail(400, "INVALID_OFFICE", name.message);
    out.name = name.value;
  }
  if (!partial || input?.code !== undefined) {
    const raw = cleanText(input?.code, { label: "Office code", max: LIMITS.code });
    if (!raw.ok) return fail(400, "INVALID_OFFICE", raw.message);
    const code = raw.value ? raw.value.toUpperCase() : null;
    if (code && !CODE.test(code)) return fail(400, "INVALID_OFFICE", "Office code may contain letters, digits, dashes and underscores.");
    out.code = code;
  }
  if (!partial || input?.description !== undefined) {
    const d = cleanText(input?.description, { label: "Description", max: LIMITS.description });
    if (!d.ok) return fail(400, "INVALID_OFFICE", d.message);
    out.description = d.value;
  }
  if (input?.placeholder !== undefined) {
    if (typeof input.placeholder !== "boolean") return fail(400, "INVALID_OFFICE", "placeholder must be true or false.");
    out.placeholder = input.placeholder;
  }
  return { ok: true, value: out };
}
export function findOfficeDuplicate(db, name, code, exceptId = null) {
  for (const o of list(db, KEYS.offices)) {
    if (o.id === exceptId) continue;
    if (name && nameKey(o.name) === nameKey(name)) return { office: o, by: "name" };
    if (code && o.code && o.code === code) return { office: o, by: "code" };
  }
  return null;
}
const duplicateFail = ({ office, by }) => fail(409, "OFFICE_DUPLICATE", office.active === false
  ? `An archived office already uses this ${by}. Restore it instead of creating another.`
  : `An office with this ${by} already exists.`);
export const officeById = (db, id) => list(db, KEYS.offices).find((o) => o.id === id) || null;

export function createOffice(ctx, input, extra = {}) {
  const p = parseOffice(input, { partial: false });
  if (!p.ok) return p;
  const dup = findOfficeDuplicate(ctx.db, p.value.name, p.value.code);
  if (dup) return duplicateFail(dup);
  const office = {
    id: ctx.newId("off"), name: p.value.name, code: p.value.code, description: p.value.description,
    active: true, placeholder: p.value.placeholder === true, archived_on: null, import_batch_id: extra.import_batch_id ?? null,
    created_at: ctx.nowIso, created_by: ctx.actor.id, updated_at: ctx.nowIso, updated_by: ctx.actor.id
  };
  col(ctx.db, KEYS.offices).push(office);
  return done(office, { audit: [{ entity: "office", id: office.id, action: "OFFICE_CREATED", before: null, after: snap(office) }] });
}
export function updateOffice(ctx, id, patch) {
  const office = officeById(ctx.db, id);
  if (!office) return fail(404, "OFFICE_NOT_FOUND", "Office not found.");
  const p = parseOffice(patch, { partial: true });
  if (!p.ok) return p;
  const dup = findOfficeDuplicate(ctx.db, p.value.name, p.value.code, id);
  if (dup) return duplicateFail(dup);
  if (!Object.keys(p.value).some((k) => p.value[k] !== office[k])) return done(office);
  const before = snap(office);
  Object.assign(office, p.value, { updated_at: ctx.nowIso, updated_by: ctx.actor.id });
  return done(office, { audit: [{ entity: "office", id, action: "OFFICE_UPDATED", before, after: snap(office) }] });
}
export function setOfficeActive(ctx, id, active) {
  const office = officeById(ctx.db, id);
  if (!office) return fail(404, "OFFICE_NOT_FOUND", "Office not found.");
  if ((office.active !== false) === active) return done(office);
  const before = snap(office);
  office.active = active; office.archived_on = active ? null : ctx.today;
  office.updated_at = ctx.nowIso; office.updated_by = ctx.actor.id;
  const open = list(ctx.db, KEYS.appointments).filter((a) => a.office_id === id && !a.cancelled && (a.ends_on == null || a.ends_on >= ctx.today)).length;
  return done(office, {
    audit: [{ entity: "office", id, action: active ? "OFFICE_RESTORED" : "OFFICE_ARCHIVED", before, after: snap(office) }],
    warnings: !active && open ? [`${open} appointment(s) are still current. Archiving stops new requests being routed here; end the appointments separately.`] : []
  });
}

// ------------------------------------------------------------ activities
export const activityById = (db, id) => list(db, KEYS.activities).find((a) => a.id === id) || null;
function parseActivity(input, { partial }) {
  const out = {};
  if (!partial || input?.name !== undefined) {
    const n = cleanText(input?.name, { label: "Activity name", max: LIMITS.name, required: true });
    if (!n.ok) return fail(400, "INVALID_ACTIVITY", n.message);
    out.name = n.value;
  }
  if (!partial || input?.description !== undefined) {
    const d = cleanText(input?.description, { label: "Description", max: LIMITS.description });
    if (!d.ok) return fail(400, "INVALID_ACTIVITY", d.message);
    out.description = d.value;
  }
  return { ok: true, value: out };
}
const activityClash = (db, officeId, name, exceptId) => list(db, KEYS.activities).some((a) => a.office_id === officeId && a.id !== exceptId && nameKey(a.name) === nameKey(name));

export function createActivity(ctx, input) {
  const office = officeById(ctx.db, input?.office_id);
  if (!office) return fail(404, "OFFICE_NOT_FOUND", "Office not found.");
  if (office.active === false) return fail(409, "OFFICE_ARCHIVED", "This office is archived. Restore it first.");
  const p = parseActivity(input, { partial: false });
  if (!p.ok) return p;
  if (activityClash(ctx.db, office.id, p.value.name, null)) return fail(409, "ACTIVITY_DUPLICATE", "This office already has an activity with that name.");
  const activity = { id: ctx.newId("act"), office_id: office.id, name: p.value.name, description: p.value.description, active: true, archived_on: null,
    created_at: ctx.nowIso, created_by: ctx.actor.id, updated_at: ctx.nowIso, updated_by: ctx.actor.id };
  col(ctx.db, KEYS.activities).push(activity);
  return done(activity, { audit: [{ entity: "office_activity", id: activity.id, action: "OFFICE_ACTIVITY_CREATED", before: null, after: snap(activity) }] });
}
export function updateActivity(ctx, id, patch) {
  const activity = activityById(ctx.db, id);
  if (!activity) return fail(404, "ACTIVITY_NOT_FOUND", "Activity not found.");
  const p = parseActivity(patch, { partial: true });
  if (!p.ok) return p;
  if (p.value.name && activityClash(ctx.db, activity.office_id, p.value.name, id)) return fail(409, "ACTIVITY_DUPLICATE", "This office already has an activity with that name.");
  if (!Object.keys(p.value).some((k) => p.value[k] !== activity[k])) return done(activity);
  const before = snap(activity);
  Object.assign(activity, p.value, { updated_at: ctx.nowIso, updated_by: ctx.actor.id });
  return done(activity, { audit: [{ entity: "office_activity", id, action: "OFFICE_ACTIVITY_UPDATED", before, after: snap(activity) }] });
}
export function setActivityActive(ctx, id, active) {
  const activity = activityById(ctx.db, id);
  if (!activity) return fail(404, "ACTIVITY_NOT_FOUND", "Activity not found.");
  if ((activity.active !== false) === active) return done(activity);
  if (active && officeById(ctx.db, activity.office_id)?.active === false) return fail(409, "OFFICE_ARCHIVED", "Restore the office first.");
  const before = snap(activity);
  activity.active = active; activity.archived_on = active ? null : ctx.today;
  activity.updated_at = ctx.nowIso; activity.updated_by = ctx.actor.id;
  return done(activity, { audit: [{ entity: "office_activity", id, action: active ? "OFFICE_ACTIVITY_RESTORED" : "OFFICE_ACTIVITY_ARCHIVED", before, after: snap(activity) }] });
}

// ------------------------------------------------------------ appointments
export const appointmentById = (db, id) => list(db, KEYS.appointments).find((a) => a.id === id) || null;
function parseDates(input, { startRequired }) {
  if ((startRequired || input?.starts_on !== undefined) && !isIsoDate(input?.starts_on)) return fail(400, "INVALID_DATE", "Start date must be a real date in YYYY-MM-DD form.");
  if (input?.ends_on !== undefined && input.ends_on !== null && !isIsoDate(input.ends_on)) return fail(400, "INVALID_DATE", "End date must be a real date in YYYY-MM-DD form, or empty.");
  return { ok: true };
}
function checkActivity(db, officeId, activityId) {
  if (activityId === undefined || activityId === null || activityId === "") return { ok: true, value: null };
  const activity = activityById(db, activityId);
  if (!activity || activity.office_id !== officeId || activity.active === false) return fail(400, "INVALID_ACTIVITY", "Choose an active activity that belongs to this office.");
  return { ok: true, value: activity.id };
}
function employmentIssue(db, userId, startsOn) {
  const records = list(db, KEYS.employment).filter((r) => r.user_id === userId);
  if (records.length === 0) return { warning: "No employment record exists for this person yet. Office access follows the appointment dates until HR records employment." };
  if (!records.some((r) => covers(r, startsOn))) return { error: fail(409, "EMPLOYMENT_NOT_COVERING", "No employment record covers the appointment start date.") };
  return {};
}
const sameSlot = (a, b) => a.user_id === b.user_id && a.office_id === b.office_id && (a.activity_id ?? null) === (b.activity_id ?? null);
function overlapIssue(db, candidate, exceptIds = []) {
  const clash = list(db, KEYS.appointments).find((a) => !a.cancelled && !exceptIds.includes(a.id) && sameSlot(a, candidate) && overlaps(a, candidate));
  return clash ? fail(409, "APPOINTMENT_OVERLAP", "This person already holds that appointment during part of those dates.") : null;
}

export function createAppointment(ctx, input, { predecessorId = null } = {}) {
  const office = officeById(ctx.db, input?.office_id);
  if (!office) return fail(404, "OFFICE_NOT_FOUND", "Office not found.");
  if (office.active === false) return fail(409, "OFFICE_ARCHIVED", "This office is archived. Restore it first.");
  const dates = parseDates(input, { startRequired: true });
  if (!dates.ok) return dates;
  const startsOn = input.starts_on; const endsOn = input.ends_on ?? null;
  if (endsOn !== null && endsOn < startsOn) return fail(400, "INVALID_DATE", "The end date cannot be before the start date.");
  const title = cleanText(input?.title, { label: "Title", max: LIMITS.title });
  if (!title.ok) return fail(400, "INVALID_APPOINTMENT", title.message);
  const act = checkActivity(ctx.db, office.id, input?.activity_id);
  if (!act.ok) return act;
  const staff = resolveStaff(ctx, input);
  if (!staff.ok) return staff;
  const record = { id: ctx.newId("apt"), office_id: office.id, activity_id: act.value, user_id: staff.user.id, title: title.value,
    starts_on: startsOn, ends_on: endsOn, predecessor_id: predecessorId, cancelled: false, cancelled_on: null,
    created_at: ctx.nowIso, created_by: ctx.actor.id, updated_at: ctx.nowIso, updated_by: ctx.actor.id };
  const clash = overlapIssue(ctx.db, record);
  if (clash) return clash;
  const emp = employmentIssue(ctx.db, staff.user.id, startsOn);
  if (emp.error) return emp.error;
  col(ctx.db, KEYS.appointments).push(record);
  return done(record, { audit: [{ entity: "office_appointment", id: record.id, action: "OFFICE_APPOINTMENT_CREATED", before: null, after: snap(record) }], warnings: emp.warning ? [emp.warning] : [] });
}

// The recorded actor on earlier decisions is never touched: the predecessor is only END-DATED and the successor is a
// separate new appointment linked by predecessor_id.
export function succeedAppointment(ctx, id, input) {
  const predecessor = appointmentById(ctx.db, id);
  if (!predecessor || predecessor.cancelled) return fail(404, "APPOINTMENT_NOT_FOUND", "Appointment not found.");
  if (!isIsoDate(input?.starts_on)) return fail(400, "INVALID_DATE", "Start date must be a real date in YYYY-MM-DD form.");
  if (input.starts_on <= predecessor.starts_on) return fail(400, "INVALID_DATE", "The successor must start after the predecessor started.");
  const newEnd = shiftDay(input.starts_on, -1);
  const staff = resolveStaff(ctx, input);
  if (!staff.ok) return staff;
  if (staff.user.id === predecessor.user_id) return fail(400, "SAME_PERSON", "The successor must be a different person.");
  const created = createAppointment(ctx, {
    office_id: predecessor.office_id, activity_id: predecessor.activity_id, user_id: staff.user.id, title: input.title ?? predecessor.title,
    starts_on: input.starts_on, ends_on: input.ends_on ?? null
  }, { predecessorId: predecessor.id });
  if (!created.ok) return created;
  const before = snap(predecessor);
  if (predecessor.ends_on === null || predecessor.ends_on > newEnd) {
    predecessor.ends_on = newEnd; predecessor.updated_at = ctx.nowIso; predecessor.updated_by = ctx.actor.id;
  }
  return done({ predecessor, successor: created.value }, {
    audit: [{ entity: "office_appointment", id: predecessor.id, action: "OFFICE_APPOINTMENT_ENDED_BY_SUCCESSION", before, after: snap(predecessor) }, ...created.audit],
    warnings: created.warnings
  });
}

export function updateAppointment(ctx, id, patch) {
  const a = appointmentById(ctx.db, id);
  if (!a || a.cancelled) return fail(404, "APPOINTMENT_NOT_FOUND", "Appointment not found.");
  const dates = parseDates(patch, { startRequired: false });
  if (!dates.ok) return dates;
  const next = {};
  if (patch?.title !== undefined) {
    const t = cleanText(patch.title, { label: "Title", max: LIMITS.title });
    if (!t.ok) return fail(400, "INVALID_APPOINTMENT", t.message);
    next.title = t.value;
  }
  if (patch?.activity_id !== undefined) {
    const act = checkActivity(ctx.db, a.office_id, patch.activity_id);
    if (!act.ok) return act;
    next.activity_id = act.value;
  }
  if (patch?.starts_on !== undefined && patch.starts_on !== a.starts_on) {
    if (a.starts_on <= ctx.today) return fail(409, "APPOINTMENT_STARTED", "This appointment has already started, so its start date is part of the record. End it and add a new one instead.");
    if (patch.starts_on <= ctx.today) return fail(409, "APPOINTMENT_STARTED", "A start date cannot be moved into the past.");
    next.starts_on = patch.starts_on;
  }
  if (patch?.ends_on !== undefined) next.ends_on = patch.ends_on;
  const merged = { ...a, ...next };
  if (merged.ends_on != null && merged.ends_on < merged.starts_on) return fail(400, "INVALID_DATE", "The end date cannot be before the start date.");
  if (!Object.keys(next).some((k) => next[k] !== a[k])) return done(a);
  const clash = overlapIssue(ctx.db, merged, [a.id]);
  if (clash) return clash;
  const before = snap(a);
  Object.assign(a, next, { updated_at: ctx.nowIso, updated_by: ctx.actor.id });
  return done(a, { audit: [{ entity: "office_appointment", id, action: "OFFICE_APPOINTMENT_UPDATED", before, after: snap(a) }] });
}

// Archive = end it (or cancel it if it never began). Nothing is deleted.
export function archiveAppointment(ctx, id, input = {}) {
  const a = appointmentById(ctx.db, id);
  if (!a) return fail(404, "APPOINTMENT_NOT_FOUND", "Appointment not found.");
  if (a.cancelled) return done(a);
  const before = snap(a);
  if (a.starts_on > ctx.today) { a.cancelled = true; a.cancelled_on = ctx.today; }
  else {
    const endsOn = input?.ends_on ?? ctx.today;
    if (!isIsoDate(endsOn)) return fail(400, "INVALID_DATE", "End date must be a real date in YYYY-MM-DD form.");
    if (endsOn < a.starts_on) return fail(400, "INVALID_DATE", "The end date cannot be before the start date.");
    if (a.ends_on !== null && a.ends_on <= endsOn) return done(a);
    a.ends_on = endsOn;
  }
  a.updated_at = ctx.nowIso; a.updated_by = ctx.actor.id;
  return done(a, { audit: [{ entity: "office_appointment", id, action: a.cancelled ? "OFFICE_APPOINTMENT_CANCELLED" : "OFFICE_APPOINTMENT_ARCHIVED", before, after: snap(a) }] });
}

// ------------------------------------------------------------ views (no personal HR values anywhere)
export const officeView = (o) => ({ id: o.id, name: o.name, code: o.code ?? null, description: o.description ?? null, active: o.active !== false, placeholder: o.placeholder === true, archived_on: o.archived_on ?? null });
export const activityView = (a) => ({ id: a.id, office_id: a.office_id, name: a.name, description: a.description ?? null, active: a.active !== false });
export function appointmentView(db, a, today, { includeStaffId = false } = {}) {
  const user = list(db, "users").find((u) => u.id === a.user_id);
  const status = a.starts_on > today ? "scheduled" : (a.ends_on !== null && a.ends_on < today ? "ended" : "current");
  const view = { id: a.id, office_id: a.office_id, activity_id: a.activity_id ?? null, user_id: a.user_id, name: user?.name ?? null,
    title: a.title ?? null, starts_on: a.starts_on, ends_on: a.ends_on ?? null, status, predecessor_id: a.predecessor_id ?? null };
  if (includeStaffId) view.staff_id = user?.worker_ref ?? null;
  return view;
}
export function directoryList(db, { today, includeStaffId = false, q = "", officeId = "", includeArchived = false }) {
  const needle = nameKey(q);
  return list(db, KEYS.offices)
    .filter((o) => (includeArchived || o.active !== false) && (!officeId || o.id === officeId))
    .map((o) => ({
      ...officeView(o),
      activities: list(db, KEYS.activities).filter((a) => a.office_id === o.id && (includeArchived || a.active !== false)).map(activityView),
      appointments: list(db, KEYS.appointments).filter((a) => a.office_id === o.id && !a.cancelled).map((a) => appointmentView(db, a, today, { includeStaffId }))
    }))
    .filter((o) => !needle || [o.name, o.code, o.description, ...o.appointments.map((a) => a.name), ...o.appointments.map((a) => a.staff_id)].some((v) => nameKey(v).includes(needle)));
}
