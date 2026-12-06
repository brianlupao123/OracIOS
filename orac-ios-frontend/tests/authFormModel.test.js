// Batch 5.3 (B5d): auth/account form rules and wiring.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateLogin, validateForgot, validateReset, validateAccessRequest } from "../src/authFormModel.js";
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

test("login: email required and checked; password NOT required client-side (dev sign-in is email only)", () => {
  assert.equal(validateLogin({ email: "" })[0].message, "Enter your email address");
  assert.equal(validateLogin({ email: "admin" })[0].message, "Enter an email address in the format name@company.com");
  assert.deepEqual(validateLogin({ email: "admin@orac.co.zw", password: "" }), []);
});

test("forgot password mirrors the email rule", () => {
  assert.deepEqual(validateForgot({ email: "x@y.zw" }), []);
  assert.equal(validateForgot({ email: " " }).length, 1);
});

test("reset: minimum length, byte limit and match, each on its own field", () => {
  assert.deepEqual(validateReset({ newPassword: "", confirmPassword: "" }).map((p) => p.field), ["newPassword", "confirmPassword"]);
  assert.equal(validateReset({ newPassword: "short", confirmPassword: "short" })[0].message, "Password must be at least 10 characters");
  assert.equal(validateReset({ newPassword: "é".repeat(40), confirmPassword: "é".repeat(40) })[0].field, "newPassword");
  assert.equal(validateReset({ newPassword: "longenough1", confirmPassword: "longenough2" })[0].message, "Passwords do not match");
  assert.deepEqual(validateReset({ newPassword: "longenough1", confirmPassword: "longenough1" }), []);
});

test("request access: name, email and role each get a specific message", () => {
  assert.deepEqual(validateAccessRequest({ name: "", email: "", requested_role: "" }).map((p) => p.field), ["name", "email", "requested_role"]);
  assert.deepEqual(validateAccessRequest({ name: "Demo", email: "demo@example.invalid", requested_role: "Technician" }), []);
});

test("all four public forms use noValidate, the linked summary, and keep the server message in it", () => {
  for (const f of ["src/pages/LoginPage.jsx", "src/pages/ForgotPassword.jsx", "src/pages/ResetPassword.jsx", "src/pages/RequestAccess.jsx"]) {
    const s = read(f);
    assert.match(s, /<form noValidate onSubmit=\{handleSubmit\}/, f);
    assert.match(s, /<ErrorSummary problems=\{problems\}[^>]*serverError=\{error\}/, f);
  }
});

test("nothing typed is persisted: no localStorage/sessionStorage writes in the public forms", () => {
  for (const f of ["src/pages/ForgotPassword.jsx", "src/pages/ResetPassword.jsx", "src/pages/RequestAccess.jsx", "src/authFormModel.js"]) {
    assert.equal(/localStorage\.setItem|sessionStorage\.setItem/.test(read(f)), false, f);
  }
});

test("login omits an empty password so the server rule decides (dev email-only; production 'Password is required.')", () => {
  assert.match(read("src/pages/LoginPage.jsx"), /auth\.login\(targetEmail, targetPassword \|\| undefined\)/);
});
