// Shared read contract for lanes 01 and 02 (HANDOFF.md): readOfficeDirectory(db) -> { offices, appointments, employment }.
// Pure and defensive. No authentication, no caller shaping. Only contract fields leave it, so no personal HR value can.
import { APPROVED_EMPLOYEE_ROLES } from "../../permissions.js";
import { ACCESS_STATUSES, KEYS, covers, harareToday, list } from "./model.js";

export function readOfficeDirectory(db) {
  return {
    offices: list(db, KEYS.offices).map((o) => ({ id: o.id, name: o.name, active: o.active !== false })),
    // Ended appointments are preserved; cancelled ones never took effect and are left out.
    appointments: list(db, KEYS.appointments).filter((a) => !a.cancelled)
      .map((a) => ({ id: a.id, office_id: a.office_id, user_id: a.user_id, starts_on: a.starts_on, ends_on: a.ends_on ?? null })),
    employment: list(db, KEYS.employment).map((e) => ({ user_id: e.user_id, starts_on: e.starts_on, ends_on: e.ends_on ?? null, status: e.status }))
  };
}

// No employment record yet = nothing to contradict the appointment. Once HR records employment, access needs a covering working record.
export function employmentAllows(db, userId, day) {
  const records = list(db, KEYS.employment).filter((r) => r.user_id === userId);
  if (records.length === 0) return true;
  return records.some((r) => ACCESS_STATUSES.includes(r.status) && covers(r, day));
}

// Membership = current non-cancelled appointment + working login account + employment that allows it.
// It never grants a permission: the account role (permissions.js) still decides what the person may do.
export function isOfficeMember(db, userId, officeId, day = harareToday()) {
  const user = list(db, "users").find((u) => u.id === userId);
  if (!user || !user.is_active || !APPROVED_EMPLOYEE_ROLES.includes(user.role)) return false;
  const appointed = list(db, KEYS.appointments).some((a) => a.user_id === userId && a.office_id === officeId && !a.cancelled && covers(a, day));
  return appointed && employmentAllows(db, userId, day);
}

export function currentMemberIds(db, officeId, day = harareToday()) {
  const ids = new Set(list(db, KEYS.appointments).filter((a) => a.office_id === officeId && !a.cancelled && covers(a, day)).map((a) => a.user_id));
  return [...ids].filter((id) => isOfficeMember(db, id, officeId, day));
}
