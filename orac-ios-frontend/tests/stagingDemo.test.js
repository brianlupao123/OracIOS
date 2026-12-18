import test from "node:test";
import assert from "node:assert/strict";
import { demoAvailable, demoRoles, createDemoWindow } from "../src/stagingDemo.js";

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
test("switches cannot prolong the demo or survive clearing", () => {
  let time = 3;
  const demo = createDemoWindow(() => time);
  assert.equal(demo.read(), "");
  demo.start("example");
  time += 599999;
  assert.equal(demo.read(), "example");
  time++;
  assert.equal(demo.read(), "");
  demo.start("example");
  demo.clear();
  assert.equal(demo.read(), "");
});
