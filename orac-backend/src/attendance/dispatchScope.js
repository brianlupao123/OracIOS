import { roles } from "../permissions.js";
import { dispatchHasActiveInvoice } from "../dispatchFreeze.js";
import { isAssignedToDispatch } from "../dispatchAssignment.js";

// Active-dispatch and roster gate for attendance clock actions.
// Enforces that any dispatch_card_id referenced by a clock-in or clock-out:
//   1) exists in db.dispatch_cards,
//   2) is still active and has no active invoice freeze,
//   3) includes the technician on the dispatch roster / linked worksheets, and
//   4) for shared_kiosk (Supervisor) entries, assigns that Supervisor to the dispatch.
export function isActiveAttendanceDispatch(db, dispatch) {
  if (!dispatch) return false;
  const status = String(dispatch.status || "active").trim().toLowerCase();
  return status === "active" && !dispatchHasActiveInvoice(db, dispatch);
}

export function validateClockDispatch({ db, dispatchCardId, technician, actor }) {
  if (!dispatchCardId) return { ok: true, dispatch: null };
  const dispatch = (db.dispatch_cards || []).find((card) => card.id === dispatchCardId);
  if (!dispatch) {
    return { ok: false, status: 400, code: "ATTENDANCE_DISPATCH_UNKNOWN", message: "That dispatch could not be found." };
  }
  if (!isActiveAttendanceDispatch(db, dispatch)) {
    return { ok: false, status: 409, code: "ATTENDANCE_DISPATCH_INACTIVE", message: "This dispatch is not active for attendance." };
  }
  if (!isAssignedToDispatch(technician, dispatch, db)) {
    return { ok: false, status: 403, code: "ATTENDANCE_NOT_ON_DISPATCH_ROSTER", message: "This technician is not assigned to that dispatch roster." };
  }
  if (actor?.role === roles.SUPERVISOR && !isAssignedToDispatch(actor, dispatch, db)) {
    return { ok: false, status: 403, code: "ATTENDANCE_SUPERVISOR_NOT_ASSIGNED", message: "This Supervisor is not assigned to that dispatch." };
  }
  return { ok: true, dispatch };
}
