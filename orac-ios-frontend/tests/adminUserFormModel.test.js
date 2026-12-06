import test from "node:test";
import assert from "node:assert/strict";
import { validateUserForm, buildUserPayload, USER_ROLE_OPTIONS } from "../src/adminUserFormModel.js";

const ok = { name: "Training Person", email: "person@example.invalid", password: "long-enough-pass", role: "Technician", client_id: "" };

test("valid technician passes; each missing field is reported once in form order", () => {
  assert.deepEqual(validateUserForm(ok), []);
  const e = validateUserForm({ name: " ", email: "nope", password: "short", role: "Admin" });
  assert.deepEqual(e.map((x) => x.field), ["name", "email", "password"]);
});

test("Client Viewer needs a client that still exists", () => {
  assert.equal(validateUserForm({ ...ok, role: "Client Viewer" })[0].field, "client_id");
  assert.match(validateUserForm({ ...ok, role: "Client Viewer", client_id: "gone" }, { clientIds: ["c1"] })[0].message, /no longer available/);
  assert.deepEqual(validateUserForm({ ...ok, role: "Client Viewer", client_id: "c1" }, { clientIds: ["c1"] }), []);
});

test("edit keeps password optional but rejects a short new one", () => {
  assert.deepEqual(validateUserForm({ ...ok, password: "" }, { isEdit: true }), []);
  assert.equal(validateUserForm({ ...ok, password: "short" }, { isEdit: true })[0].field, "password");
});

test("payload: client link only for Client Viewer; technician-only keys are not invented when absent", () => {
  const admin = buildUserPayload({ name: "A", email: "a@example.invalid", password: "", is_active: "true" }, { role: "Admin", clientId: "c1" });
  assert.equal(admin.client_id, ""); assert.ok(!("password" in admin)); assert.ok(!("national_id" in admin)); assert.ok(!("bank_account" in admin)); assert.equal(admin.is_active, true);
  const cv = buildUserPayload({ name: "C", email: "c@example.invalid", password: "x", is_active: "false" }, { role: "Client Viewer", clientId: "c1" });
  assert.equal(cv.client_id, "c1"); assert.equal(cv.is_active, false);
});

test("Technician create leaves blank payment fields out and edit preserves a requested clear", () => {
  const fields = { national_id: " ", employee_code: " X1 ", bank_account: "", hourly_rate: "4.5", ot_15_rate: "", ot_20_rate: "0" };
  const creation = buildUserPayload(fields, { role: "Technician" });
  assert.equal(creation.national_id, null);
  assert.equal(creation.employee_code, "X1");
  assert.equal(creation.hourly_rate, 4.5);
  assert.equal(creation.ot_20_rate, 0);
  assert.ok(!("bank_account" in creation));
  assert.ok(!("ot_15_rate" in creation));
  assert.equal(buildUserPayload(fields, { role: "Technician", isEdit: true }).bank_account, null);
});

test("the verified pilot role list includes all four specialist roles", () => {
  assert.equal(USER_ROLE_OPTIONS.length, 12);
  for (const role of ["Procurement & Stores", "Fleet & Facilities", "HSE & Quality", "Human Resources"]) {
    assert.ok(USER_ROLE_OPTIONS.includes(role));
    const payload = buildUserPayload({ trade: "Fitter", bank_account: "fixture", is_active: "true" }, { role });
    assert.deepEqual(payload, { role, client_id: "", is_active: true });
  }
});
