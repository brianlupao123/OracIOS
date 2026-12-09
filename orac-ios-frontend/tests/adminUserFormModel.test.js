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

test("Technician create leaves blank payment fields out and never sends per-user rates or roster site", () => {
  const fields = { national_id: " ", employee_code: " X1 ", bank_account: "", hourly_rate: "4.5", ot_15_rate: "", ot_20_rate: "0", assigned_site: "Mine A" };
  const creation = buildUserPayload(fields, { role: "Technician" });
  assert.equal(creation.national_id, null);
  assert.equal(creation.employee_code, "X1");
  assert.ok(!("hourly_rate" in creation));
  assert.ok(!("ot_20_rate" in creation));
  assert.ok(!("assigned_site" in creation));
  assert.ok(!("bank_account" in creation));
  assert.ok(!("ot_15_rate" in creation));
});

test("edit preserves hidden National ID and encrypted settlement values when their controls are blank", () => {
  const edit = buildUserPayload({ national_id: "", employee_code: "", ecocash_number: "", payment_method: "", bank_name: "", bank_account: "", bank_branch: "" }, {
    role: "Technician", isEdit: true, loadedFields: ["role", "trade", "employee_code"]
  });
  assert.ok(!("national_id" in edit));
  assert.ok(!("ecocash_number" in edit));
  assert.ok(!("payment_method" in edit));
  assert.ok(!("bank_name" in edit));
  assert.ok(!("bank_account" in edit));
  assert.ok(!("bank_branch" in edit));
  assert.equal(edit.employee_code, null, "the Admin projection loads this field, so blank remains an explicit clear");
});

test("legacy phone field maps to the encrypted EcoCash API field; explicit clears remain null", () => {
  const legacy = buildUserPayload({ phone_number: " +263 77 123 ", bank_account: "", clear_payment_details: "" }, { role: "Technician", isEdit: true, loadedFields: [] });
  assert.equal(legacy.ecocash_number, "+263 77 123");
  assert.ok(!("phone_number" in legacy));
  const cleared = buildUserPayload({ clear_payment_details: "true", clear_national_id: "true" }, { role: "Technician", isEdit: true, loadedFields: [] });
  assert.equal(cleared.national_id, null);
  for (const key of ["ecocash_number", "payment_method", "bank_name", "bank_account", "bank_branch"]) assert.equal(cleared[key], null);
});

test("the verified pilot role list includes all four specialist roles", () => {
  assert.equal(USER_ROLE_OPTIONS.length, 12);
  for (const role of ["Procurement & Stores", "Fleet & Facilities", "HSE & Quality", "Human Resources"]) {
    assert.ok(USER_ROLE_OPTIONS.includes(role));
    const payload = buildUserPayload({ trade: "Fitter", bank_account: "fixture", is_active: "true" }, { role });
    assert.deepEqual(payload, { role, client_id: "", is_active: true });
  }
});
