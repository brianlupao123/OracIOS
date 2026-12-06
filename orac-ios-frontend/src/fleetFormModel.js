// Batch 4.1 (B4h): Fleet form rules. Mirrors orac-backend/src/schemas.js (CreateVehicleSchema,
// DispatchVehicleSchema, LogFuelSchema) exactly; the server stays the authority. Payloads are unchanged.
const blank = (v) => String(v ?? "").trim() === "";
const num = (v) => (v === "" || v === null || v === undefined ? NaN : Number(v));

export const FLEET_FIELD_IDS = {
  vehicle: { plate_number: "fleet-plate-number", make: "fleet-make", model: "fleet-model", vehicle_type: "fleet-vehicle-type", current_odometer_km: "fleet-current-odometer-km", vid_certificate_number: "fleet-vid-certificate-number", vid_expiry_date: "fleet-vid-certificate-expiry-d", insurance_expiry_date: "fleet-insurance-policy-expiry-" },
  dispatch: { vehicle_id: "fleet-select-available-vehicle", driver_name: "fleet-driver-name", departure_odometer_km: "fleet-departure-odometer-km", destination: "fleet-destination-mine-plant", purpose: "fleet-operational-purpose" },
  fuel: { vehicle_id: "fleet-select-vehicle", voucher_number: "fleet-voucher-number", litres: "fleet-litres", cost_usd: "fleet-total-cost-usd", odometer_km: "fleet-current-odometer-km-2" },
};

export function validateVehicleFields(f) {
  const p = [];
  if (blank(f.plate_number)) p.push({ field: "plate_number", message: "Enter the plate number" });
  if (blank(f.make)) p.push({ field: "make", message: "Enter the make" });
  if (blank(f.model)) p.push({ field: "model", message: "Enter the model" });
  if (!(num(f.current_odometer_km) >= 0)) p.push({ field: "current_odometer_km", message: "Odometer must be 0 km or more" });
  if (blank(f.vid_certificate_number)) p.push({ field: "vid_certificate_number", message: "Enter the VID certificate number" });
  if (blank(f.vid_expiry_date)) p.push({ field: "vid_expiry_date", message: "Enter the VID certificate expiry date" });
  if (blank(f.insurance_expiry_date)) p.push({ field: "insurance_expiry_date", message: "Enter the insurance policy expiry date" });
  return p;
}

export function validateDispatchFields(f) {
  const p = [];
  if (blank(f.vehicle_id)) p.push({ field: "vehicle_id", message: "Choose an available vehicle" });
  if (blank(f.driver_name)) p.push({ field: "driver_name", message: "Enter the driver name" });
  if (!(num(f.departure_odometer_km) >= 0)) p.push({ field: "departure_odometer_km", message: "Departure odometer must be 0 km or more" });
  if (blank(f.destination)) p.push({ field: "destination", message: "Enter the destination mine or plant" });
  if (blank(f.purpose)) p.push({ field: "purpose", message: "Enter the operational purpose" });
  return p;
}

export function validateFuelFields(f) {
  const p = [];
  if (blank(f.vehicle_id)) p.push({ field: "vehicle_id", message: "Choose a vehicle" });
  if (blank(f.voucher_number)) p.push({ field: "voucher_number", message: "Enter the voucher number" });
  if (!(num(f.litres) > 0)) p.push({ field: "litres", message: "Litres must be more than 0" });
  if (!(num(f.cost_usd) >= 0)) p.push({ field: "cost_usd", message: "Total cost must be 0 or more" });
  if (!(num(f.odometer_km) >= 0)) p.push({ field: "odometer_km", message: "Odometer must be 0 km or more" });
  return p;
}

export const withoutProblems = (problems, ...fields) => problems.filter((x) => !fields.includes(x.field));
