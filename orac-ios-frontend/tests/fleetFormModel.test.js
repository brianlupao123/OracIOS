// Batch 4.1 (B4h): Fleet dialogs use shared controls, a linked summary and the server's own rules.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FLEET_FIELD_IDS, validateVehicleFields, validateDispatchFields, validateFuelFields } from "../src/fleetFormModel.js";
const page = readFileSync(new URL("../src/pages/FleetManagementPage.jsx", import.meta.url), "utf8");

test("rules mirror the backend schemas (required text, odometer >= 0, litres > 0, cost >= 0)", () => {
  assert.deepEqual(validateVehicleFields({ plate_number: "", make: "T", model: "H", current_odometer_km: -1, vid_certificate_number: "", vid_expiry_date: "", insurance_expiry_date: "" }).map((p) => p.field),
    ["plate_number", "current_odometer_km", "vid_certificate_number", "vid_expiry_date", "insurance_expiry_date"]);
  assert.deepEqual(validateFuelFields({ vehicle_id: "v1", voucher_number: "V", litres: 0, cost_usd: 0, odometer_km: 10 }).map((p) => p.field), ["litres"]);
  assert.deepEqual(validateDispatchFields({ vehicle_id: "", driver_name: "D", departure_odometer_km: 0, destination: "X", purpose: "Y" }).map((p) => p.field), ["vehicle_id"]);
});

test("every Fleet field id is preserved and each dialog has a summary + noValidate", () => {
  for (const ids of Object.values(FLEET_FIELD_IDS)) for (const id of Object.values(ids)) assert.match(page, new RegExp(`<Field id="${id}"`), id);
  assert.equal((page.match(/<form noValidate onSubmit=/g) || []).length, 3);
  assert.equal((page.match(/<ErrorSummary /g) || []).length, 3);
});

test("payload shapes are unchanged: the same API calls with the same form objects", () => {
  assert.match(page, /await fleet\.createVehicle\(vehicleForm\);/);
  assert.match(page, /await fleet\.dispatchVehicle\(dispatchForm\);/);
  assert.match(page, /await fleet\.logFuel\(\{\s*\.\.\.fuelForm,\s*litres: Number\(fuelForm\.litres\),\s*cost_usd: Number\(fuelForm\.cost_usd\),\s*odometer_km: Number\(fuelForm\.odometer_km\)\s*\}\);/);
});

test("no native browser bubbles or raw grey form classes remain in the dialogs", () => {
  const dialogs = page.slice(page.indexOf("MODAL: REGISTER VEHICLE"));
  assert.equal(/\brequired\n/.test(dialogs), false);
  assert.equal(/border-gray-300/.test(dialogs), false);
});
