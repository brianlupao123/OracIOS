import test from "node:test";
import assert from "node:assert/strict";
import { AdminCreateUserSchema, AdminUpdateUserSchema, CreateArtisanQualificationSchema, CreateVehicleSchema, RecordMineInductionSchema, VerifyArtisanDispatchGateSchema } from "../src/schemas.js";
import { listCode } from "../src/listedOrOther.js";
import { tradeName } from "../src/trades.js";

test("a listed answer is unchanged and a typed one is stored in the same style", () => {
  for (const code of ["4X4_FIELD_BAKKIE", "ZIMPLATS_NGEZI", "JOURNEYMAN_CLASS_1"]) assert.equal(listCode(code), code);
  assert.equal(listCode("  Tipper   truck (10t) "), "TIPPER_TRUCK_10T");
  assert.equal(listCode(" --- "), "");
});

test("a vehicle type that is not in the list can be typed, but not left empty", () => {
  const vehicle = { plate_number: "TST 001", make: "Test", model: "One", vid_certificate_number: "1", vid_expiry_date: "2027-01-01", insurance_expiry_date: "2027-01-01" };
  assert.equal(CreateVehicleSchema.parse({ ...vehicle, vehicle_type: "Tipper truck" }).vehicle_type, "TIPPER_TRUCK");
  assert.equal(CreateVehicleSchema.parse(vehicle).vehicle_type, "4X4_FIELD_BAKKIE");
  for (const vehicle_type of ["", "  ", "x".repeat(61)]) assert.equal(CreateVehicleSchema.safeParse({ ...vehicle, vehicle_type }).success, false);
});

test("a typed mine site matches in the site-entry safety check, however it was written", () => {
  const induction = RecordMineInductionSchema.parse({ technician_id: "t", technician_name: "T", mine_site: "New Shaft 2", induction_card_number: "1", induction_date: "2026-01-01", expiry_date: "2027-01-01" });
  const gate = VerifyArtisanDispatchGateSchema.parse({ dispatch_card_id: "d", technician_id: "t", mine_site: "new shaft  2" });
  assert.equal(induction.mine_site, gate.mine_site);
  assert.notEqual(induction.mine_site, VerifyArtisanDispatchGateSchema.parse({ dispatch_card_id: "d", technician_id: "t", mine_site: "New Shaft 3" }).mine_site);
});

test("other trades and qualifications can be recorded", () => {
  const saved = CreateArtisanQualificationSchema.parse({ technician_id: "t", technician_name: "T", trade_discipline: "Millwright", qualification_type: "Crane operator", certificate_number: "1", issuing_authority: "A", issue_date: "2026-01-01", expiry_date: "2027-01-01" });
  assert.deepEqual([saved.trade_discipline, saved.qualification_type], ["MILLWRIGHT", "CRANE_OPERATOR"]);
});

test("a person's trade keeps the listed spelling, or what was typed", () => {
  assert.equal(tradeName(" boilermaker "), "Boilermaker");
  assert.equal(tradeName("Turner  and Machinist"), "Turner and Machinist");
  for (const wrong of ["", "x", "123", "<b>", "y".repeat(41), null]) assert.equal(tradeName(wrong), null);
  const user = { name: "Test", email: "t@example.invalid", password: "0123456789", role: "Technician" };
  assert.equal(AdminCreateUserSchema.parse({ ...user, trade: "millwright" }).trade, "millwright");
  assert.equal(AdminUpdateUserSchema.parse({ trade: null }).trade, null);
  assert.equal(AdminCreateUserSchema.safeParse({ ...user, trade: "<script>" }).success, false);
});
