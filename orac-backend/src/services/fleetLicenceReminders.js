import { createHash } from "node:crypto";
import { hasPermission, roles } from "../permissions.js";

const fleetDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Africa/Harare", year: "numeric", month: "2-digit", day: "2-digit"
});
const dayMs = 86_400_000;

function calendarDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const instant = new Date(value + "T00:00:00Z");
  if (!Number.isFinite(instant.getTime()) || instant.toISOString().slice(0, 10) !== value) return null;
  return instant.getTime() / dayMs;
}

export function updateFleetLicenceReminders(db, now = new Date()) {
  const today = calendarDay(fleetDate.format(now));
  if (today === null) throw new Error("Cannot determine the Fleet reminder date");
  const vehicleById = new Map((db.vehicles || []).map(vehicle => [vehicle.id, vehicle]));
  const recipients = (db.users || []).filter(user =>
    user.is_active === true && user.role === roles.FLEET && hasPermission(user, "manageFleetCompliance"));
  const recipientIds = new Set(recipients.map(user => user.id));
  db.notifications ??= [];

  const existing = new Set();
  for (const notice of db.notifications) {
    if (notice.type !== "fleet_licence_expiry") continue;
    existing.add(notice.id);
    const vehicle = vehicleById.get(notice.destination?.id);
    if (!vehicle || vehicle.licence_expiry_date !== notice.expiry_date || !recipientIds.has(notice.user_id)) {
      notice.resolved_at ??= now.toISOString();
    }
  }

  for (const vehicle of vehicleById.values()) {
    const expiry = calendarDay(vehicle.licence_expiry_date);
    if (expiry === null || expiry < today || expiry > today + 14) continue;
    for (const user of recipients) {
      const key = JSON.stringify([vehicle.id, vehicle.licence_expiry_date, 14, user.id]);
      const id = "fleet_licence_" + createHash("sha256").update(key).digest("hex");
      if (existing.has(id)) continue;
      db.notifications.push({
        id,
        type: "fleet_licence_expiry",
        title: "Vehicle licence due",
        message: `${vehicle.plate_number || vehicle.registration_number || "Vehicle"} licence expires on ${vehicle.licence_expiry_date}.`,
        severity: "warning",
        user_id: user.id,
        created_at: now.toISOString(),
        read_by: [],
        expiry_date: vehicle.licence_expiry_date,
        destination: { kind: "fleet_vehicle", id: vehicle.id }
      });
      existing.add(id);
    }
  }
}
