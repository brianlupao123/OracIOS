import assert from "node:assert/strict";
import test from "node:test";
import { isSubsystemDisabledForRole } from "../src/features/dashboard/roleDashboardModel.js";

test("isSubsystemDisabledForRole flags the three specialist roles only while their flag is off", () => {
  delete process.env.VITE_ORAC_PROCUREMENT_SUBSYSTEM;
  delete process.env.VITE_ORAC_FLEET_HSE_SUBSYSTEM;
  assert.equal(isSubsystemDisabledForRole("Procurement & Stores"), true);
  assert.equal(isSubsystemDisabledForRole("Fleet & Facilities"), true);
  assert.equal(isSubsystemDisabledForRole("HSE & Quality"), true);
});

test("isSubsystemDisabledForRole is false once the owning flag is enabled", () => {
  process.env.VITE_ORAC_PROCUREMENT_SUBSYSTEM = "enabled";
  process.env.VITE_ORAC_FLEET_HSE_SUBSYSTEM = "enabled";
  assert.equal(isSubsystemDisabledForRole("Procurement & Stores"), false);
  assert.equal(isSubsystemDisabledForRole("Fleet & Facilities"), false);
  assert.equal(isSubsystemDisabledForRole("HSE & Quality"), false);
  delete process.env.VITE_ORAC_PROCUREMENT_SUBSYSTEM;
  delete process.env.VITE_ORAC_FLEET_HSE_SUBSYSTEM;
});

test("isSubsystemDisabledForRole is false for roles with no owning subsystem flag", () => {
  for (const role of ["Admin", "Management", "Sales", "Finance", "Operations", "Supervisor", "Technician", "Client Viewer", "Human Resources"]) {
    assert.equal(isSubsystemDisabledForRole(role), false, role);
  }
});
