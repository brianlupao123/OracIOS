import { createHash } from "node:crypto";
import { roles } from "../permissions.js";

// In-app reminders adapted from fleetLicenceReminders.js: role-targeted, idempotent ids,
// Africa/Harare calendar days, and notices that resolve themselves once the source is corrected.
export const HR_EXPIRY_TYPE = "hr_employment_expiry";
export const FINANCE_DUE_TYPE = "finance_due_item";
export const DUE_REMINDER_TYPES = Object.freeze({ [HR_EXPIRY_TYPE]: roles.HR, [FINANCE_DUE_TYPE]: roles.FINANCE });

export const DEFAULT_LEAD_DAYS = 14;
export const MAX_LEAD_DAYS = 90;

const harareDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Africa/Harare", year: "numeric", month: "2-digit", day: "2-digit"
});
const dayMs = 86_400_000;

export function calendarDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const instant = new Date(value + "T00:00:00Z");
  if (!Number.isFinite(instant.getTime()) || instant.toISOString().slice(0, 10) !== value) return null;
  return instant.getTime() / dayMs;
}

/** Harare calendar date (YYYY-MM-DD) of an instant. */
export function harareDay(instant) {
  return harareDate.format(instant);
}

/** A bad or missing setting falls back to the default; it never silently disables reminders. */
export function resolveLeadDays(value, fallback = DEFAULT_LEAD_DAYS) {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return Number.isInteger(number) && number >= 0 && number <= MAX_LEAD_DAYS ? number : fallback;
}

function leadDaysFor(kind, options) {
  const configured = options.leadDays;
  const fromOptions = typeof configured === "object" && configured !== null ? configured[kind] : configured;
  const env = kind === "hr" ? process.env.ORAC_HR_EXPIRY_LEAD_DAYS : process.env.ORAC_FINANCE_DUE_LEAD_DAYS;
  return resolveLeadDays(fromOptions ?? env);
}

const activeWithRole = (db, role) =>
  (db.users || []).filter(user => user.is_active === true && user.role === role);

function reconcile(db, now, { type, items, recipients, today, lead, allowOverdue, build }) {
  const stats = { created: 0, resolved: 0, reopened: 0 };
  const wanted = new Map();
  for (const item of items) {
    const due = calendarDay(item.due);
    if (due === null) continue;
    const phase = due < today ? (allowOverdue ? "overdue" : null) : due - today <= lead ? "upcoming" : null;
    if (!phase) continue;
    for (const user of recipients) {
      const key = JSON.stringify([type, item.key, item.due, phase, user.id]);
      wanted.set(type + "_" + createHash("sha256").update(key).digest("hex"), { item, phase, user });
    }
  }
  const existing = new Map();
  for (const notice of db.notifications) {
    if (notice.type !== type) continue;
    existing.set(notice.id, notice);
    if (!wanted.has(notice.id)) {
      if (!notice.resolved_at) { notice.resolved_at = now.toISOString(); stats.resolved++; }
    } else if (notice.resolved_at) {
      delete notice.resolved_at; notice.read_by = []; stats.reopened++;
    }
  }
  for (const [id, { item, phase, user }] of wanted) {
    if (existing.has(id)) continue;
    db.notifications.push({
      id, type, user_id: user.id, read_by: [], created_at: now.toISOString(),
      due_date: item.due, phase, severity: phase === "overdue" ? "critical" : "warning",
      ...build(item, phase), destination: item.destination
    });
    stats.created++;
  }
  return stats;
}

/**
 * options.readDirectory(db) -> { offices, appointments, employment } is OPTIONAL (lane 01 contract).
 * When it is missing or throws, HR reminders are skipped and existing HR notices are left untouched:
 * missing data must never be read as "everything was corrected".
 */
export function updateOfficeDueReminders(db, now = new Date(), options = {}) {
  const today = calendarDay(harareDay(now));
  if (today === null) throw new Error("Cannot determine the reminder date");
  db.notifications ??= [];
  const result = { hr: null, finance: null, skipped: [] };

  let directory = null;
  try { directory = typeof options.readDirectory === "function" ? options.readDirectory(db) : null; } catch { directory = null; }
  if (!directory || !Array.isArray(directory.employment)) {
    result.skipped.push("hr_employment_expiry: office directory unavailable");
  } else {
    const names = new Map((db.users || []).map(user => [user.id, user.name || user.full_name]));
    const items = directory.employment
      .filter(row => row && typeof row.status === "string" && row.status.toLowerCase() === "active" && row.ends_on && row.user_id)
      .map(row => ({
        key: row.user_id, due: row.ends_on, subject: names.get(row.user_id) || "A staff member",
        destination: null // HR staff workspace destination is registered in the shared destinations table (see INTEGRATION_NOTES.md)
      }));
    result.hr = reconcile(db, now, {
      type: HR_EXPIRY_TYPE, items, recipients: activeWithRole(db, roles.HR), today,
      lead: leadDaysFor("hr", options), allowOverdue: false,
      build: item => ({
        title: "Employment ending soon",
        message: `${item.subject}'s employment record ends on ${item.due}. Check the renewal or exit steps.`
      })
    });
  }

  const dueItems = (db.finance_due_items || [])
    .filter(row => row?.state === "open" && (row.kind === "expense" || row.kind === "subscription"))
    .map(row => ({
      key: row.id, due: row.due_date, subject: row.title || "A bill",
      destination: { kind: "finance_due_item", id: row.id }
    }));
  result.finance = reconcile(db, now, {
    type: FINANCE_DUE_TYPE, items: dueItems, recipients: activeWithRole(db, roles.FINANCE), today,
    lead: leadDaysFor("finance", options), allowOverdue: true,
    build: (item, phase) => ({
      title: phase === "overdue" ? "Bill ORAC owes is overdue" : "Bill ORAC owes is due soon",
      message: `${item.subject} ${phase === "overdue" ? "was due on" : "is due on"} ${item.due}.`
    })
  });
  return result;
}
