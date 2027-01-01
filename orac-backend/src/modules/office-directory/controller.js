// HTTP handlers: Admin directory, open directory read, routing offices, HR employment. Handlers only mutate req.db and
// call req.store.audit(); persistence is the store's job, like internalWorkRequestsController.js.
import { hasPermission } from "../../permissions.js";
import { assignStaffId, isStaffIdEligible, normalizeTypedStaffId } from "../../workerRef.js";
import { harareToday } from "./model.js";
import * as dir from "./directoryService.js";
import * as emp from "./employmentService.js";
import * as imp from "./importService.js";
import { routingOffices } from "./requestRouting.js";

const actorFor = (req) => req.db?.users?.find((u) => u.id === req.user?.id);
const reply = (res, status, body) => res.status(status).json(body);
const forbid = (res, actor, what) => reply(res, 403, { success: false, message: `Role ${actor?.role || "Unknown"} cannot ${what}.` });
const isProduction = () => process.env.NODE_ENV === "production";

function context(req, actor) {
  return { db: req.db, actor, today: harareToday(), nowIso: new Date().toISOString(), newId: (p) => req.store.id(p), normaliseStaffId: normalizeTypedStaffId, isStaffEligible: isStaffIdEligible };
}
// Audit entries are written only after the service has succeeded.
function finish(req, res, actor, result, { status = 200, view = (v) => v } = {}) {
  if (!result.ok) return reply(res, result.status, { success: false, code: result.code, message: result.message });
  for (const e of result.audit || []) req.store.audit(req.db, actor, e.entity, e.id, e.action, e.before, e.after);
  return reply(res, status, { success: true, data: view(result.value), warnings: result.warnings || [] });
}
const guarded = (permission, what, fn) => (req, res) => {
  const actor = actorFor(req);
  if (!hasPermission(actor, permission)) return forbid(res, actor, what);
  return fn(req, res, actor, context(req, actor));
};
const asAppt = (ctx) => (a) => dir.appointmentView(ctx.db, a, ctx.today, { includeStaffId: true });

// ---- open reads
export const getDirectory = guarded("viewOfficeDirectory", "view the office directory", (req, res, actor, ctx) => {
  const q = typeof req.query?.q === "string" ? req.query.q.slice(0, 80) : "";
  const officeId = typeof req.query?.office_id === "string" ? req.query.office_id : "";
  const privileged = hasPermission(actor, "manageOfficeDirectory") || hasPermission(actor, "viewStaffEmployment");
  const includeArchived = privileged && req.query?.include_archived === "1";
  return reply(res, 200, { success: true, data: { today: ctx.today, offices: dir.directoryList(req.db, { today: ctx.today, includeStaffId: privileged, q, officeId, includeArchived }) } });
});
export const getRoutingOffices = guarded("createInternalWorkRequest", "raise internal work requests", (req, res, actor, ctx) =>
  reply(res, 200, { success: true, data: routingOffices(req.db, ctx.today) }));

// ---- Admin
const manage = (what, fn) => guarded("manageOfficeDirectory", what, fn);
export const postOffice = manage("manage offices", (req, res, a, c) => finish(req, res, a, dir.createOffice(c, req.body), { status: 201, view: dir.officeView }));
export const patchOffice = manage("manage offices", (req, res, a, c) => finish(req, res, a, dir.updateOffice(c, req.params.id, req.body), { view: dir.officeView }));
export const archiveOffice = manage("manage offices", (req, res, a, c) => finish(req, res, a, dir.setOfficeActive(c, req.params.id, false), { view: dir.officeView }));
export const restoreOffice = manage("manage offices", (req, res, a, c) => finish(req, res, a, dir.setOfficeActive(c, req.params.id, true), { view: dir.officeView }));
export const postActivity = manage("manage office activities", (req, res, a, c) => finish(req, res, a, dir.createActivity(c, req.body), { status: 201, view: dir.activityView }));
export const patchActivity = manage("manage office activities", (req, res, a, c) => finish(req, res, a, dir.updateActivity(c, req.params.id, req.body), { view: dir.activityView }));
export const archiveActivity = manage("manage office activities", (req, res, a, c) => finish(req, res, a, dir.setActivityActive(c, req.params.id, false), { view: dir.activityView }));
export const restoreActivity = manage("manage office activities", (req, res, a, c) => finish(req, res, a, dir.setActivityActive(c, req.params.id, true), { view: dir.activityView }));
export const postAppointment = manage("manage appointments", (req, res, a, c) => finish(req, res, a, dir.createAppointment(c, req.body), { status: 201, view: asAppt(c) }));
export const patchAppointment = manage("manage appointments", (req, res, a, c) => finish(req, res, a, dir.updateAppointment(c, req.params.id, req.body), { view: asAppt(c) }));
export const archiveAppointment = manage("manage appointments", (req, res, a, c) => finish(req, res, a, dir.archiveAppointment(c, req.params.id, req.body), { view: asAppt(c) }));
export const postSuccessor = manage("manage appointments", (req, res, a, c) =>
  finish(req, res, a, dir.succeedAppointment(c, req.params.id, req.body), { status: 201, view: (v) => ({ predecessor: asAppt(c)(v.predecessor), successor: asAppt(c)(v.successor) }) }));

// ---- approved import
export const previewImport = manage("preview an office import", (req, res, a) => finish(req, res, a, imp.previewOfficeImport(req.db, req.body?.rows, { production: isProduction() })));
export const commitImport = manage("commit an office import", (req, res, a, c) =>
  finish(req, res, a, imp.commitOfficeImport(c, req.body?.rows, req.body?.token, { production: isProduction(), sourceLabel: typeof req.body?.source_label === "string" ? req.body.source_label.slice(0, 80) : null }),
    { status: 201, view: (v) => ({ already_applied: v.already_applied, batch: imp.importBatchView(v.batch) }) }));
export const rollbackImport = manage("roll back an office import", (req, res, a, c) =>
  finish(req, res, a, imp.rollbackOfficeImport(c, req.params.id), { view: (v) => ({ removed: v.removed, batch: imp.importBatchView(v.batch) }) }));
export const getImports = manage("view office imports", (req, res) => reply(res, 200, { success: true, data: imp.listImportBatches(req.db) }));

// ---- HR employment (HR / Admin only; nobody maintains their own record)
const own = (actor, res, userId) => (userId === actor.id ? reply(res, 403, { success: false, message: "You cannot maintain your own employment record." }) : null);
export const getEmployment = guarded("viewStaffEmployment", "view employment records", (req, res) =>
  reply(res, 200, { success: true, data: emp.listEmployment(req.db, { userId: typeof req.query?.user_id === "string" ? req.query.user_id : "", status: typeof req.query?.status === "string" ? req.query.status : "" }) }));
function confirmEmployment(ctx, result) {
  if (!result.ok) return result;
  const record = result.value;
  const person = ctx.db.users.find(u => u.id === record.user_id);
  if (record.status === "active" && record.starts_on <= ctx.today &&
      (!record.ends_on || record.ends_on >= ctx.today) && person && !person.worker_ref &&
      person.role !== "Client Viewer" && person.is_active !== false && assignStaffId(ctx.db, person)) {
    result.audit.push({ entity:"user", id:person.id, action:"STAFF_ID_ASSIGNED", before:null, after:{ assigned:true } });
  }
  return result;
}
export const postEmployment = guarded("manageStaffEmployment", "maintain employment records", (req, res, actor, ctx) => {
  const staff = dir.resolveStaff(ctx, req.body, { eligible: isStaffIdEligible });
  if (staff.ok) { const blocked = own(actor, res, staff.user.id); if (blocked) return blocked; }
  return finish(req, res, actor, confirmEmployment(ctx, emp.createEmployment(ctx, req.body)), { status: 201, view: (e) => emp.employmentView(req.db, e) });
});
export const patchEmployment = guarded("manageStaffEmployment", "maintain employment records", (req, res, actor, ctx) => {
  const record = emp.employmentById(req.db, req.params.id);
  if (record) { const blocked = own(actor, res, record.user_id); if (blocked) return blocked; }
  return finish(req, res, actor, confirmEmployment(ctx, emp.updateEmployment(ctx, req.params.id, req.body)), { view: (e) => emp.employmentView(req.db, e) });
});
