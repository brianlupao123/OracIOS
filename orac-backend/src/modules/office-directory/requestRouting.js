// Office-aware routing for Internal Work Requests. A request WITHOUT office_id keeps the existing role-scoped flow.
// A request WITH office_id is visible to and workable by CURRENT members of that office who hold the addressed role.
// Appointments grant no permission; access follows the dates, so a successor inherits open work while history keeps the real actor.
import { currentMemberIds, isOfficeMember } from "./directoryReader.js";
import { KEYS, harareToday, list } from "./model.js";

export const OFFICE_HANDOVER_AUDIT = "INTERNAL_WORK_REQUEST_OFFICE_HANDOVER";
export const isRoutedRequest = (record) => typeof record?.office_id === "string" && record.office_id.length > 0;
export const officeNameFor = (db, officeId) => (officeId ? list(db, KEYS.offices).find((o) => o.id === officeId)?.name ?? null : null);
export const isRoutedRecipient = (db, record, actor, day = harareToday()) =>
  Boolean(actor) && actor.role === record.recipient_role && isOfficeMember(db, actor.id, record.office_id, day);
export function canReadRouted(db, record, actor, { relation, auditReader }, day = harareToday()) {
  return Boolean(relation.isRequester || auditReader || relation.isAssignee || relation.isResolver || isRoutedRecipient(db, record, actor, day));
}
export function routedInboxVisible(db, record, actor, relation, day = harareToday()) {
  if (relation.isRequester) return false;
  return isRoutedRecipient(db, record, actor, day) || relation.isAssignee || relation.isResolver;
}
// A current member may take over a claim when the holder is no longer a member of that office.
export function mayTakeOver(db, record, actor, day = harareToday()) {
  if (!isRoutedRequest(record) || !record.assigned_to_user_id || record.assigned_to_user_id === actor.id) return false;
  return isRoutedRecipient(db, record, actor, day) && !isOfficeMember(db, record.assigned_to_user_id, record.office_id, day);
}
export function routingOffices(db, day = harareToday()) {
  return list(db, KEYS.offices).filter((o) => o.active !== false).map((o) => {
    const roles = new Set(currentMemberIds(db, o.id, day).map((id) => list(db, "users").find((u) => u.id === id)?.role).filter(Boolean));
    return { id: o.id, name: o.name, recipient_roles: [...roles].sort() };
  });
}
export function resolveRoutingOffice(db, officeId, recipientRole, day = harareToday()) {
  const office = typeof officeId === "string" ? list(db, KEYS.offices).find((o) => o.id === officeId) : null;
  if (!office || office.active === false) return { ok: false, status: 400, message: "The selected office is not available." };
  const roles = routingOffices(db, day).find((o) => o.id === office.id)?.recipient_roles || [];
  if (!roles.includes(recipientRole)) return { ok: false, status: 409, message: `That office has no current ${recipientRole} appointee. Choose another office, or send the request to the team without an office.` };
  return { ok: true, office };
}
