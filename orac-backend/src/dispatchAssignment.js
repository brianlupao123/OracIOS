import { roles } from "./permissions.js";

// Pure dispatch assignment check shared cleanly across controllers and attendance scoping.
export function isAssignedToDispatch(actor, dispatch, db) {
  if ([roles.ADMIN, roles.OPERATIONS].includes(actor.role)) return true;
  const linkedWorksheets = (db.field_worksheets || []).filter((worksheet) => worksheet.dispatch_card_id === dispatch.id);
  if (actor.role === roles.TECHNICIAN) {
    return dispatch.assigned_technician_id === actor.id ||
      dispatch.technician_id === actor.id ||
      dispatch.assigned_to === actor.id ||
      (dispatch.assigned_technician_ids || []).includes(actor.id) ||
      linkedWorksheets.some((worksheet) => worksheet.technician_id === actor.id);
  }
  if (actor.role === roles.SUPERVISOR) {
    return dispatch.assigned_supervisor_id === actor.id ||
      dispatch.supervisor_id === actor.id ||
      linkedWorksheets.some((worksheet) => worksheet.supervisor_id === actor.id);
  }
  return false;
}
