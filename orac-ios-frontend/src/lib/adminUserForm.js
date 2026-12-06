const TECHNICIAN_TEXT = ["trade", "national_id", "employee_code", "phone_number", "ecocash_number", "payment_method", "bank_name", "bank_account", "bank_branch", "assigned_site"];
const OPTIONAL_SETTLEMENT = ["phone_number", "ecocash_number", "payment_method", "bank_name", "bank_account", "bank_branch", "assigned_site"];
const TECHNICIAN_RATES = ["hourly_rate", "ot_15_rate", "ot_20_rate"];

export function buildAdminUserPayload(form, { editing = false } = {}) {
  const payload = Object.fromEntries(form);
  payload.is_active = payload.is_active === "true";
  if (!payload.password) delete payload.password;
  if (payload.role !== "Technician") {
    for (const key of [...TECHNICIAN_TEXT, ...TECHNICIAN_RATES]) delete payload[key];
    return payload;
  }

  for (const key of TECHNICIAN_TEXT) {
    if (!(key in payload)) continue;
    const value = String(payload[key]).trim();
    if (!value && !editing && OPTIONAL_SETTLEMENT.includes(key)) delete payload[key];
    else payload[key] = value || null;
  }
  for (const key of TECHNICIAN_RATES) {
    if (!(key in payload)) continue;
    if (String(payload[key]).trim() === "") {
      delete payload[key];
      continue;
    }
    const rate = Number(payload[key]);
    payload[key] = Number.isFinite(rate) ? rate : null;
  }
  return payload;
}
