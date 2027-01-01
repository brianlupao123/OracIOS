import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("Unauthorised deep links return to the signed-in dashboard", () => {
  const app = read("src/App.jsx");
  const denied = read("src/pages/AccessDeniedPage.jsx");
  assert.match(app, /GuardedRoute/);
  assert.match(app, /path="\/reports" element={<GuardedRoute/);
  assert.match(denied, /<Navigate to="\/" replace/);
  assert.match(denied, /state=\{\{ returned: reason \}\}/, "Home explains why the person was brought back");
  assert.doesNotMatch(denied, /Access restricted/);
});

test("Chat 3 displays a session-expiry state on the sign-in route", () => {
  const app = read("src/App.jsx");
  const login = read("src/pages/LoginPage.jsx");
  assert.match(app, /setSessionExpired\(true\)/);
  assert.match(login, /data-evidence="session-expired-state"/);
});

test("Chat 3 keeps UAT evidence out of Git and enables export for structured reports", () => {
  assert.match(read(".gitignore"), /^evidence\/uat\/$/m);
  assert.match(read("src/pages/ReportsPage.jsx"), /const canExport = Boolean\(data\)/);
  assert.match(read("src/pages/ReportsPage.jsx"), /data-evidence="reports-page"/);
});
