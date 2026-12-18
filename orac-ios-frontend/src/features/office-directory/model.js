// Pure helpers for the office directory UI. No React, no network.
export const asList = (value) => (Array.isArray(value) ? value : []);

export const APPOINTMENT_STATUS_LABEL = Object.freeze({ current: "Current", ended: "Ended", scheduled: "Starts later" });

// Offices a requester can route to for the chosen recipient role. A role with no appointee is not offered.
export function officesForRole(offices, role) {
  // With no role chosen yet, every office with any appointee is listed; the server re-checks the role on submit.
  return asList(offices).filter((o) => (role ? asList(o.recipient_roles).includes(role) : asList(o.recipient_roles).length > 0));
}

// Body for POST /admin/office-imports/commit: the rows and token exactly as previewed.
export const importBody = (rows, token, sourceLabel) => ({ rows, token, source_label: sourceLabel || undefined });

export function describeImport(summary) {
  if (!summary) return "";
  const parts = [`${summary.create} to create`];
  if (summary.duplicate_existing) parts.push(`${summary.duplicate_existing} already exist`);
  if (summary.duplicate_in_file) parts.push(`${summary.duplicate_in_file} repeated in the file`);
  if (summary.invalid) parts.push(`${summary.invalid} invalid`);
  return parts.join(", ");
}

// Date-only values stay strings (YYYY-MM-DD); never run them through Date.
export const isIsoDate = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
