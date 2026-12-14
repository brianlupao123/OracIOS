const TECHNICIAN_TEXT = ["trade", "national_id", "ecocash_number", "payment_method", "bank_name", "bank_account", "bank_branch"];
const OPTIONAL_SETTLEMENT = ["ecocash_number", "payment_method", "bank_name", "bank_account", "bank_branch"];
const TECHNICIAN_RATES = ["hourly_rate", "ot_15_rate", "ot_20_rate"];

export function buildAdminUserPayload(form, { editing = false, preserveEmpty = [] } = {}) {
  const payload = Object.fromEntries(form);
  // Compatibility with older portal bundles that called the encrypted EcoCash field phone_number.
  if (!("ecocash_number" in payload) && "phone_number" in payload) payload.ecocash_number = payload.phone_number;
  delete payload.phone_number;
  const clearNationalId = payload.clear_national_id === "true" || payload.clear_national_id === "on";
  const clearPaymentDetails = payload.clear_payment_details === "true" || payload.clear_payment_details === "on";
  delete payload.clear_national_id;
  delete payload.clear_payment_details;
  // These values are governed elsewhere (Finance rate books and dispatch rosters), not user columns.
  for (const key of TECHNICIAN_RATES) delete payload[key];
  delete payload.assigned_site;
  payload.is_active = payload.is_active === "true";
  if (!payload.password) delete payload.password;
  if (payload.role === "Client Viewer") delete payload.employee_code;
  if ("employee_code" in payload && payload.employee_code !== null) {
    const code = String(payload.employee_code).trim();
    if (editing && !code && preserveEmpty.includes("employee_code")) delete payload.employee_code;
    else payload.employee_code = code || null;
  }
  if (payload.role !== "Technician") {
    for (const key of [...TECHNICIAN_TEXT, ...TECHNICIAN_RATES]) delete payload[key];
    return payload;
  }

  if (clearNationalId) payload.national_id = null;
  if (clearPaymentDetails) {
    for (const key of OPTIONAL_SETTLEMENT.slice(0, 5)) payload[key] = null;
  }

  for (const key of TECHNICIAN_TEXT) {
    if (!(key in payload)) continue;
    if (payload[key] === null) continue;
    const value = String(payload[key]).trim();
    // Admin user lists intentionally omit National ID and decrypted payment data. A blank edit
    // control for a value we did not load means "leave unchanged", never an implicit clear.
    if (editing && !value && preserveEmpty.includes(key)) {
      delete payload[key];
      continue;
    }
    if (!value && !editing && OPTIONAL_SETTLEMENT.includes(key)) delete payload[key];
    else payload[key] = value || null;
  }
  return payload;
}
