import test from "node:test";
import assert from "node:assert/strict";
import { NAV_GROUPS, ROLES, visibleNavigation, visibleNavigationGroups } from "../src/accessPolicy.js";
import { readFileSync } from "node:fs";
import { surveysEnabled } from "../src/surveyFlags.js";
import { feedbackAndQrEnabled } from "../src/feedbackFlags.js";
import { fleetHseEnabled } from "../src/fleetAndHseFlags.js";
import { artisanVaultEnabled } from "../src/artisanFlags.js";
import { iotAndSyncEnabled } from "../src/iotAndSyncFlags.js";

test("grouped navigation preserves the route-level visibility policy", () => {
  for (const role of Object.values(ROLES)) {
    const groupedPaths = visibleNavigationGroups(role).flatMap((group) => group.items.map((item) => item.path)).sort();
    const flatPaths = visibleNavigation(role).map((item) => item.path).sort();
    assert.deepEqual(groupedPaths, flatPaths, role);
  }
});

test("commercial and field work keep related operational pages together", () => {
  const commercial = NAV_GROUPS.find((group) => group.id === "commercial");
  const fieldWork = NAV_GROUPS.find((group) => group.id === "field-work");
  assert.deepEqual(commercial.paths, ["/portal", "/service-requests", "/quotations", "/finance", "/internal-requests",
    ...(surveysEnabled() ? ["/surveys"] : []), ...(feedbackAndQrEnabled() ? ["/feedback"] : [])]);
  assert.deepEqual(fieldWork.paths, ["/worksheets", "/monthly-worksheets", ...(fleetHseEnabled() ? ["/fleet", "/hse"] : []),
    ...(artisanVaultEnabled() ? ["/artisans"] : []), ...(feedbackAndQrEnabled() ? ["/qr-tools"] : []), ...(iotAndSyncEnabled() ? ["/telemetry"] : [])]);
});

test("sidebar groups are collapsible, expose state to assistive tech and keep one-item areas as direct links", () => {
  const src = readFileSync(new URL("../src/components/layout/SidebarPanel.jsx", import.meta.url), "utf8");
  assert.match(src, /aria-expanded=\{open\}/);
  assert.match(src, /aria-controls=\{listId\}/);
  assert.match(src, /group\.items\.length === 1/);
  assert.match(src, /aria-current=\{childActive \? "page" : undefined\}/);
});

test("sidebar adds Contracts, Kiosk mode and Timesheet sub-filters without widening any route", async () => {
  const { sidebarGroups, TIMESHEET_STATUS_FILTERS } = await import("../src/navModel.js");
  const { canAccessRoute } = await import("../src/accessPolicy.js");
  for (const role of Object.values(ROLES)) {
    const items = sidebarGroups(role).flatMap((g) => g.items);
    for (const item of items) assert.ok(canAccessRoute(role, item.path), `${role} listed ${item.path} without route access`);
    assert.equal(items.some((i) => i.path === "/contracts"), canAccessRoute(role, "/contracts"), `${role} contracts`);
    assert.equal(items.some((i) => i.path === "/kiosk"), canAccessRoute(role, "/kiosk"), `${role} kiosk`);
    const ts = items.find((i) => i.path === "/worksheets");
    if (ts) assert.deepEqual(ts.children.map((c) => c.label), TIMESHEET_STATUS_FILTERS.map((f) => f.label));
  }
  assert.deepEqual(TIMESHEET_STATUS_FILTERS.map((f) => f.label), ["All Timesheets", "Draft", "Awaiting client", "Awaiting Supervisor", "Approved", "Returned"]);
});

test("the Timesheets page reads its status filter from the URL so sidebar sub-items stay in step", () => {
  const src = readFileSync(new URL("../src/pages/WorksheetsPage.jsx", import.meta.url), "utf8");
  assert.match(src, /searchParams\.get\("status"\)/);
  assert.match(src, /next\.set\("status", key\)/);
});

test("compact screens keep labelled primary navigation and a route-safe More menu", () => {
  const src = readFileSync(new URL("../src/layouts/PortalLayout.jsx", import.meta.url), "utf8");
  assert.match(src, /aria-label="Mobile primary" className="orac-mobile-tabs min-\[900px\]:hidden"/);
  assert.match(src, /navGroups\.slice\(0, 4\)/);
  assert.match(src, /<span>More<\/span>/);
});

test("all twelve roles see only registered sidebar index routes", async () => {
  const { sidebarGroups } = await import("../src/navModel.js");
  const { canAccessRoute } = await import("../src/accessPolicy.js");
  const app = readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
  const signedInRoutes = app.slice(app.indexOf('<Route path="/*"'));
  const paths = new Set(Array.from(signedInRoutes.matchAll(/<Route path="([^"]+)"/g), ([, path]) => path));
  const roles = [...Object.values(ROLES), "Procurement & Stores", "Fleet & Facilities", "HSE & Quality", "Human Resources"];

  for (const role of roles) {
    const groups = sidebarGroups(role);
    assert.ok(groups.every(({ items }) => items.length <= 7), `${role} has an oversized group`);
    const links = groups.flatMap((group) => group.items);
    assert.equal(links[0]?.path, "/", `${role} can find Dashboard first`);
    assert.equal(new Set(links.map(({ path }) => path)).size, links.length);
    for (const link of links) {
      assert.ok(canAccessRoute(role, link.path), `${role}: ${link.path} is not allowed`);
      assert.ok(paths.has(link.path), `${role}: ${link.path} has no index route`);
    }
    assert.equal(canAccessRoute(role, "/internal-meetings"), role !== ROLES.CLIENT_VIEWER);
    for (const path of ["/job-cards", "/invoice-readiness", "/daily-timesheets", "/contractor-logs", "/internal-meetings"]) {
      assert.equal(links.some((link) => link.path === path), canAccessRoute(role, path), `${role}: ${path}`);
    }
  }
});

test("role work follows Dashboard, and infrequent Admin tools move without disappearing", async () => {
  const { sidebarGroups } = await import("../src/navModel.js");
  const admin = sidebarGroups(ROLES.ADMIN);
  const ops = sidebarGroups(ROLES.OPERATIONS);
  const supervisor = sidebarGroups(ROLES.SUPERVISOR);
  const finance = sidebarGroups(ROLES.FINANCE);

  assert.deepEqual(admin[0].items.slice(0, 2).map(({ path }) => path), ["/", "/admin"]);
  assert.equal(admin.at(-1).id, "more-tools");
  assert.ok(admin.at(-1).items.some(({ path }) => path === "/imports"));
  assert.ok(admin.at(-1).items.some(({ path }) => path === "/operational-data"));
  assert.equal(ops[1].items[0].path, "/job-cards");
  assert.equal(supervisor[1].items[0].path, "/worksheets");
  assert.equal(finance[1].items[0].path, "/finance");
});
