import { createHash } from "node:crypto";
import { calendarDay, harareDay } from "./officeDueReminders.js";

// Source-based monthly summary for ONE office. Everything is computed from stored records at request
// time; nothing is typed in by hand. Pure: no db writes, no clock reads, no HTTP.
const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
export const isReportMonth = value => typeof value === "string" && MONTH.test(value);

/** Africa/Harare calendar date of a stored value: date-only strings as-is, instants converted. */
export function harareDateKey(value) {
  if (typeof value !== "string") return null;
  if (calendarDay(value) !== null) return value;
  const time = Date.parse(value);
  return Number.isFinite(time) ? harareDay(new Date(time)) : null;
}

const sumBy = (target, currency, minor) => { target[currency] = (target[currency] || 0) + minor; };

// A source says how to attribute a record to an office, which date puts it in a month, and what
// "amended" / "reversed" mean for that collection. Only sources whose fields are known are registered;
// further collections are added through options.extraSources after their field names are confirmed.
export const DEFAULT_SOURCES = Object.freeze([
  {
    key: "transport", label: "Staff transport requests", collection: "transport_requests",
    dateBasis: "created (Harare date)",
    officeOf: row => row.officeId, dateOf: row => row.createdAt, stateOf: row => row.status,
    versionOf: row => row.status, amountOf: () => null,
    isAmended: () => false, isReversed: () => false
  },
  {
    // Bills ORAC owes. Customer receipts / invoice payments are a different collection and are never read here.
    key: "bills_owed", label: "Bills ORAC owes (expenses and subscriptions)", collection: "finance_due_items",
    dateBasis: "due date",
    officeOf: row => row.office_id, dateOf: row => row.due_date, stateOf: row => row.state,
    versionOf: row => `${row.revision}:${row.state}:${row.due_date}:${row.amount_minor}`,
    amountOf: row => Number.isSafeInteger(row.amount_minor) ? { currency: row.currency, minor: row.amount_minor } : null,
    isAmended: row => (row.history || []).some(entry => entry.change?.before),
    isReversed: row => row.state === "cancelled" || (row.history || []).some(entry => entry.change?.reversal === true),
    originalAmountOf: row => (row.history || []).find(entry => entry.change?.before?.amount_minor !== undefined)?.change.before.amount_minor ?? null
  }
]);

function summariseSource(source, rows, officeId, month) {
  const section = {
    key: source.key, label: source.label, date_basis: source.dateBasis,
    record_count: 0, by_state: {}, amounts_by_state: {}, amended_count: 0, reversed_count: 0, lines: []
  };
  const excluded = { out_of_month: 0, unusable_date: 0 };
  const fingerprints = [];
  for (const row of rows) {
    if (source.officeOf(row) !== officeId) continue; // another office's record: not counted, not mentioned
    const date = harareDateKey(source.dateOf(row));
    if (date === null) { excluded.unusable_date++; continue; }
    if (date.slice(0, 7) !== month) { excluded.out_of_month++; continue; }
    const state = String(source.stateOf(row));
    const amount = source.amountOf(row);
    const amended = source.isAmended(row);
    const reversed = source.isReversed(row);
    section.record_count++;
    section.by_state[state] = (section.by_state[state] || 0) + 1;
    if (amount) sumBy(section.amounts_by_state[state] ??= {}, amount.currency, amount.minor);
    if (amended) section.amended_count++;
    if (reversed) section.reversed_count++;
    section.lines.push({
      id: row.id, date, state, amount, amended, reversed,
      original_amount_minor: amended && source.originalAmountOf ? source.originalAmountOf(row) : null
    });
    fingerprints.push([source.key, row.id, source.versionOf(row)]);
  }
  section.lines.sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)));
  return { section, excluded, fingerprints };
}

export function buildOfficeMonthlyReport({ db, office, month, now, extraSources = [] }) {
  if (!office?.id) throw new Error("An office is required.");
  if (!isReportMonth(month)) throw new Error("month is required in YYYY-MM format.");
  const sections = [];
  const excluded = { out_of_month: 0, unusable_date: 0 };
  const fingerprints = [];
  for (const source of [...DEFAULT_SOURCES, ...extraSources]) {
    const result = summariseSource(source, db[source.collection] || [], office.id, month);
    sections.push(result.section);
    excluded.out_of_month += result.excluded.out_of_month;
    excluded.unusable_date += result.excluded.unusable_date;
    fingerprints.push(...result.fingerprints);
  }
  fingerprints.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return {
    office: { id: office.id, name: office.name },
    month, timezone: "Africa/Harare", generated_at: now.toISOString(),
    sections, excluded,
    // Same office, month and source records -> same hash, so two readers can confirm they saw the same report.
    source_hash: createHash("sha256").update(JSON.stringify([office.id, month, fingerprints])).digest("hex"),
    notes: [
      "Amounts are minor units per currency and are never summed across currencies.",
      "Amended records use their current value; reversed or cancelled records are listed and flagged.",
      "Customer receipts are not part of this report."
    ]
  };
}

/** Who may read an office's report. Never guessed: appointment in that office, or an explicitly configured role. */
export function authoriseOfficeReport({ actor, officeId, directory, now, privilegedRoles = [] }) {
  if (actor?.is_active !== true) return { ok: false, status: 403 };
  if (!directory || !Array.isArray(directory.offices) || !Array.isArray(directory.appointments)) {
    return { ok: false, status: 503, message: "The office directory is unavailable." };
  }
  const office = directory.offices.find(item => item.id === officeId && item.active === true);
  const today = harareDay(now);
  const jobs = (directory.employment || []).filter(row => row.user_id === actor.id);
  if (jobs.length && !jobs.some(row => ["active", "on_leave"].includes(row.status) &&
      row.starts_on <= today && (!row.ends_on || row.ends_on >= today))) return { ok: false, status: 403 };
  const appointed = directory.appointments.some(row => row.user_id === actor.id && row.office_id === officeId &&
    typeof row.starts_on === "string" && row.starts_on <= today && (row.ends_on == null || row.ends_on >= today));
  const privileged = privilegedRoles.includes(actor.role);
  // Unknown office and not-your-office give the same answer.
  if (!office || !(appointed || privileged)) return { ok: false, status: 403 };
  return { ok: true, office };
}
