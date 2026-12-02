import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");

test("auth screens use a non-submit visibility toggle and preserve autocomplete", () => {
  const input = source("components/ui/PasswordInput.jsx");
  for (const [page, field] of [
    ["LoginPage", "login-password"],
    ["EnrollmentPage", "enroll-password"],
    ["ResetPassword", "reset-new-password"],
    ["ResetPassword", "reset-confirm-password"]
  ]) {
    assert.match(source(`pages/${page}.jsx`), new RegExp(`<PasswordInput\\s+id="${field}"[\\s\\S]*?autoComplete="(?:current|new)-password"`));
  }

  assert.match(input, /<Button\s+type="button"/);
  assert.match(input, /aria-controls=\{id\}/);
  assert.match(input, /type=\{visible \? "text" : "password"\}/);
  assert.doesNotMatch(input, /onPaste|onCopy/);
  assert.doesNotMatch(source("pages/LoginPage.jsx"), /Remember me/);
  assert.match(source("pages/LoginPage.jsx"), /showCapsLockHint/);
});

test("request access uses internally linked role guidance and promises review only", () => {
  const page = source("pages/RequestAccess.jsx");
  assert.match(page, /ariaDescribedBy="request-role-hint"/);
  assert.match(page, /id="request-role-hint"/);
  assert.match(source("components/SearchableSelect.jsx"), /aria-describedby=\{ariaDescribedBy\}/);
  assert.match(page, /Your request was recorded for review/);
  assert.doesNotMatch(page, /You will receive an invitation/);
  assert.match(page, /await accessRequests.submit\(form\)/);
});

test("reset enforces the UTF-8 byte limit and ties both password fields to feedback", () => {
  const page = source("pages/ResetPassword.jsx");
  assert.match(page, /MAX_PASSWORD_BYTES = 72/);
  assert.match(page, /new TextEncoder\(\).encode\(newPassword\).length <= MAX_PASSWORD_BYTES/);
  assert.match(page, /if \(!fitsByteLimit\)[\s\S]*?return;[\s\S]*?await auth.resetPassword/);
  for (const id of ["reset-password-rules", "reset-password-match"]) {
    assert.ok(page.includes(`aria-describedby="${id}"`));
    assert.ok(page.includes(`id="${id}"`));
  }
});
