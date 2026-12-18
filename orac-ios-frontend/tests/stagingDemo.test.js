import test from "node:test";
import assert from "node:assert/strict";
import { demoAvailable, demoRoles, practiceChoice } from "../src/stagingDemo.js";

test("practice shortcuts require both exact staging destinations", () => {
  const web = "https://orac-portal-staging.onrender.com";
  const api = "https://orac-operations-api-staging.fly.dev/api";
  assert.ok(demoAvailable(web, api));
  assert.ok(demoAvailable(web, api + "/"));
  for (const wrong of [undefined, "/api", api + "/extra", api.replace("-staging","")])
    assert.equal(demoAvailable(web, wrong), false);
  for (const wrong of [web + ".example", web.replace("-staging",""), web.replace("https:", "http:")])
    assert.equal(demoAvailable(wrong, api), false);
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

import { createDemoSession } from "../src/stagingDemo.js";

test("private demo session matches each selected role and forgets it after 15 minutes or explicit end", () => {
  let now = 1;
  const session = createDemoSession(() => now);
  const rows = demoRoles.map((r,i) => ({...r,status:"Active Synthetic Fixture",password:"fixture-"+i}));
  session.load(rows);
  for (const r of rows) assert.equal(session.password(r.email), r.password);
  assert.equal(session.password("other@example.test"), undefined);
  now += 900000;
  assert.equal(session.password(rows[0].email), undefined);
  session.load(rows);
  session.clear();
  assert.equal(session.active(),false);
});
test("reject wrong roles, duplicate accounts, non-fixtures and invalid files", () => {
  const session = createDemoSession();
  const r = {...demoRoles[0],status:"Active Synthetic Fixture",password:"fictional"};
  for (const rows of [null,[],[r,r],[{...r,role:"Admin"}],[{...r,status:"Active"}],[{...r,password:""}],[null]])
    assert.throws(() => session.load(rows));
  assert.equal(session.active(),false);
});
