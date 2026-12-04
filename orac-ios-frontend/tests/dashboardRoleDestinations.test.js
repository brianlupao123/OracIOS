import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { canAccessRoute, ROLES } from "../src/accessPolicy.js";
import { ROLE_DASHBOARDS, getDashboardActions, withDashboardBadges } from "../src/features/dashboard/roleDashboardModel.js";

test("dashboard commercial destinations stay inside each role's allowed routes", () => {
  const destinationFor = (role) => canAccessRoute(role, "/portal") ? "/portal" : canAccessRoute(role, "/reports") ? "/reports" : "/";

  for (const role of Object.values(ROLES)) {
    const destination = destinationFor(role);
    assert.ok(destination === "/" || canAccessRoute(role, destination), `${role} must not receive a dashboard dead end`);
  }
  assert.equal(destinationFor(ROLES.CLIENT_VIEWER), "/portal");
  assert.equal(destinationFor(ROLES.SALES), "/reports");
  assert.equal(destinationFor(ROLES.OPERATIONS), "/reports");
  assert.equal(destinationFor(ROLES.SUPERVISOR), "/reports");
});

test("v7 defines bounded, route-safe task lists for all twelve roles", () => {
  const roles = [...Object.values(ROLES), "Procurement & Stores", "Fleet & Facilities", "HSE & Quality", "Human Resources"];
  const app = readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
  const registered = new Set([...app.matchAll(/<Route path="([^"]+)"/g)].map(([, route]) => route));
  assert.deepEqual(Object.keys(ROLE_DASHBOARDS).sort(), roles.sort());
  for (const role of roles) {
    const { needsYou, next, overview } = ROLE_DASHBOARDS[role];
    assert.ok(needsYou.length >= 2 && needsYou.length <= 3, role);
    assert.ok(next.length <= 3 && overview.length <= 4, role);
    const ids = [...needsYou, ...next].map(({ id }) => id);
    assert.equal(new Set(ids).size, ids.length, role);
    for (const task of getDashboardActions(role, [...needsYou, ...next], { attendance: true })) {
      const route = task.route.split(/[?#]/, 1)[0];
      assert.ok(canAccessRoute(role, route) && registered.has(route), `${role}: ${task.route}`);
    }
    assert.ok(!getDashboardActions(role, [...needsYou, ...next]).some(({ requires }) => requires === "attendance"));
  }
  assert.ok(ROLE_DASHBOARDS.Finance.needsYou.some(({ id }) => id === "verify-po"));
  assert.ok(getDashboardActions("Sales", ROLE_DASHBOARDS.Sales.next).some(({ id }) => id === "po-status"));
});

test("sidebar badges reuse positive role task counts and keep filtered counts distinct", async () => {
  const { sidebarGroups } = await import("../src/navModel.js");
  const items = (role, counts) => withDashboardBadges(role, sidebarGroups(role), counts).flatMap((group) => group.items);
  const counts = { pending_supervisor_review: 3, returned_for_correction: 2, dispatches: 4, pending_po: 0 };
  const timesheets = items("Supervisor", counts).find((item) => item.path === "/worksheets");
  assert.equal(timesheets.badge.value, 3);
  assert.match(timesheets.badge.description, /awaiting your review/);
  assert.equal(timesheets.children.find((child) => child.key === "Returned_For_Correction").badge.value, 2);
  assert.equal(items("Technician", counts).find((item) => item.path === "/job-cards").badge.value, 4);
  assert.equal(items("Sales", counts).find((item) => item.path === "/quotations").badge, undefined);
  assert.ok(items("Client Viewer", counts).every((item) => !item.badge));
  assert.ok(items("Supervisor", { pending_supervisor_review: -1, returned_for_correction: "5" }).every((item) => !item.badge));
});
