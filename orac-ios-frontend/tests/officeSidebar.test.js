import test from "node:test";
import assert from "node:assert/strict";
import { sidebarGroups } from "../src/navModel.js";
import { demoRoles } from "../src/stagingDemo.js";
test("sidebar keeps role-specific office routes visible once, including HR without the artisan switch", () => {
 for (const {role} of demoRoles) {
  const groups = sidebarGroups(role);
  const paths = groups.flatMap(g => g.items.map(x => x.path));
  for (const [path, allowed] of [["/employment",["Admin","Human Resources"].includes(role)],["/bills",role==="Finance"],["/office-report",role!=="Client Viewer"]]) {
    assert.equal(paths.filter(x=>x===path).length,Number(allowed),role+" "+path);
  }
  if (role==="Human Resources") assert.deepEqual(groups.map(g=>g.id),["workspace","people","requests","reports"]);
 }
});
