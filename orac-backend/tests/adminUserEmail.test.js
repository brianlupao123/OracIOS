import assert from "node:assert/strict";
import test from "node:test";
import { createUser, updateUser } from "../src/controllers/adminController.js";
import { createStore } from "../src/store.js";
import { makeReq, makeRes } from "./_http.js";

test("Admin cannot assign an email already used by another account", () => {
  const admin = { id: "u_admin", name: "Admin", role: "Admin", is_active: true };
  const owner = { id: "u_owner", email: " Existing@Example.Invalid ", is_active: false };
  const target = { id: "u_target", name: "Original", email: "target@example.invalid", role: "Finance", is_active: true };
  const db = { users: [admin, owner, target], audit_logs: [] };
  const store = createStore(":memory:");
  const call = (handler, body, params) => {
    const res = makeRes();
    handler(makeReq({ body, db, store, user: admin, params }), res);
    return res;
  };

  const before = structuredClone(db);
  assert.equal(call(createUser, {
    name: "New user", email: "existing@example.invalid", role: "Management", password: "temporary-pass-1"
  }).statusCode, 409);
  assert.equal(call(updateUser, {
    name: "Must not persist", email: "EXISTING@example.invalid", password: "temporary-pass-2"
  }, { id: target.id }).statusCode, 409);
  assert.deepEqual(db, before);

  assert.equal(call(updateUser, { name: "Updated", email: target.email }, { id: target.id }).statusCode, 200);
  assert.equal(target.name, "Updated");
  assert.equal(call(updateUser, { email: "new@example.invalid" }, { id: target.id }).statusCode, 200);
  assert.equal(target.email, "new@example.invalid");
});
