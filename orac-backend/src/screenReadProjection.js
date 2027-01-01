import { DESTINATIONS } from "./notificationDestinations.js";

// These are the collections used by the corresponding read-only handlers.
// All writes and unlisted routes continue to read the complete store.
const dashboard = Object.freeze([
  "users", "quotes", "dispatch_cards", "field_worksheets", "purchase_orders",
  "procurement_requests", "supplier_pos", "goods_received_notes", "vehicles",
  "vehicle_dispatches", "pre_dispatch_ppe_checklists", "toolbox_talks",
  "hse_incident_reports", "artisan_qualifications", "mine_site_inductions",
  "virtual_technical_surveys", "client_job_feedbacks", "iot_threshold_alerts",
  "iot_sensor_telemetries", "offline_sync_journal"
]);
// Destination records are resolved against the same registry used by the view.
// Booking visibility additionally consults meetings, surveys and client ownership.
const notifications = Object.freeze([...new Set([
  "users", "notifications", "internal_meetings", "virtual_technical_surveys",
  "clients", "quotes", "dispatch_cards", "field_worksheets",
  ...Object.values(DESTINATIONS).map(spec => spec.collection)
])]);

export function screenReadCollections(name) {
  if (name === "dashboard") return dashboard;
  if (name === "notifications") return notifications;
  return null;
}

export function screenReadProjection(method, path, env = process.env) {
  if (env.ORAC_SCOPED_SCREEN_READS !== "true" || method !== "GET") return null;
  if (path === "/dashboard/role-summary") return "dashboard";
  if (path === "/notifications") return "notifications";
  return null;
}
