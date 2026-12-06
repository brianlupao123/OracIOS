// B5c: the duplicate-email refusal added on staging (e881a05, HTTP 409) is shown on the Email field.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { serverProblemField } from "../src/adminUserFormModel.js";

test("the server's duplicate-email message maps to the email field; other messages stay general", () => {
  assert.equal(serverProblemField("An account with this email already exists."), "email");
  assert.equal(serverProblemField("Cannot demote or deactivate the last active Admin."), null);
});

test("the form puts a mapped refusal into the field errors (linked summary) instead of the banner", () => {
  const src = readFileSync(new URL("../src/components/AdminUserFormModal.jsx", import.meta.url), "utf8");
  assert.match(src, /const field = serverProblemField\(e\.message\);\s*if \(field\) setErrors\(\[\{ field, message: e\.message \}\]\);/);
});
