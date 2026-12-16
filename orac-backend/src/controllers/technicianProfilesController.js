import { requirePermission } from "../permissions.js";
import { isTechnicianRecord, toTechnicianProfile } from "../technicianProfiles.js";
import { normaliseNationalId } from "../internalWorkRequestRules.js";

// GET /api/technician-profiles
// Active technicians (registered users and password-less artisan profiles) with
// Trade and National ID, so the timesheet form can auto-fill from one dropdown.
export const listTechnicianProfiles = (req, res) => {
  const actor = req.db.users.find((u) => u.id === req.user.id);
  requirePermission(actor, "viewTechnicianProfiles");

  const data = req.db.users
    .filter((user) => user.is_active && isTechnicianRecord(user))
    .map(toTechnicianProfile)
    .sort((a, b) => a.name.localeCompare(b.name));

  res.json({ success: true, data });
};

// POST /api/technician-profiles/match  { ids: ["63-294819-B-42", "260001"] }
// An Excel sheet often identifies a worker by National ID or Staff ID. National IDs are never sent to the import
// screen, so the server does the comparison and answers only which worker it is and how many matched.
export const matchTechnicianIds = (req, res) => {
  const actor = req.db.users.find((u) => u.id === req.user.id);
  requirePermission(actor, "viewTechnicianProfiles");
  const workers = req.db.users.filter((user) => user.is_active && isTechnicianRecord(user));
  const data = req.body.ids.map((id) => {
    const key = normaliseNationalId(id);
    const found = key ? workers.filter((user) => [user.national_id, user.worker_ref, user.employee_code].some((value) => value && normaliseNationalId(value) === key)) : [];
    return { id, technician_id: found.length === 1 ? found[0].id : null, matches: found.length };
  });
  res.json({ success: true, data });
};
