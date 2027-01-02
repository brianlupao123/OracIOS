import test from "node:test";
import assert from "node:assert/strict";
import { demoAvailable, demoRoles, practiceChoice } from "../src/stagingDemo.js";
import { isStagingApiBase } from "../vite.demoPolicy.js";

test("practice shortcuts require both exact staging destinations", () => {
  const web = "https://orac-portal-staging.onrender.com";
  const api = "https://orac-operations-api-staging.fly.dev/api";
  assert.ok(demoAvailable(web, isStagingApiBase(api)));
  assert.ok(demoAvailable(web, isStagingApiBase(api + "/")));
  for (const wrong of [undefined, "/api", api + "/extra", api.replace("-staging","")])
    assert.equal(demoAvailable(web, isStagingApiBase(wrong)), false);
  for (const wrong of [web + ".example", web.replace("-staging",""), web.replace("https:", "http:")])
    assert.equal(demoAvailable(wrong, isStagingApiBase(api)), false);
  assert.equal(demoAvailable(web), false);
});
test("each practice role has one distinct address and no built-in password", () => {
  assert.equal(new Set(demoRoles.map(x => x.role)).size, 12);
  assert.equal(new Set(demoRoles.map(x => x.email)).size, 12);
  for (const account of demoRoles) {
    assert.deepEqual(Object.keys(account), ["role","email"]);
    assert.match(account.email, /^[a-z]+@orac\.co\.zw$/);
  }
});
test("role selection uses only a matching or explicitly supplied password", () => {
  const email = "sales@orac.co.zw";
  assert.deepEqual(practiceChoice(email, "", "example"), { email, password: "example" });
  assert.deepEqual(practiceChoice(email, email, "example"), { email, password: "example" });
  assert.equal(practiceChoice(email, "another@example.test", "private").password, "");
  assert.equal(practiceChoice("other@example.test", "", "example"), null);
});

import { demoSession } from "../src/stagingDemo.js";
test("demo code stays in memory and can be cleared", () => {
  demoSession.load("fictional-code");
  assert.equal(demoSession.password(), "fictional-code");
  demoSession.clear();
  assert.equal(demoSession.active(), false);
});

test("demo rejection recovery recognizes only the active code and a demo address", () => {
  demoSession.load("  practice-only  ");
  try {
    assert.equal(demoSession.matches(demoRoles[0].email, "practice-only"), true);
    assert.equal(demoSession.matches(demoRoles[0].email, "unrelated"), false);
    assert.equal(demoSession.matches("other@example.test", "practice-only"), false);
  } finally {
    demoSession.clear();
  }
  assert.equal(demoSession.matches(demoRoles[1].email, "practice-only"), false);
  assert.equal(demoSession.password(), "");
});
