// ORAC Guide: link table vs the real frontend route policy, for all 12 roles (lane 03).
// Run from orac-ios-frontend/: node --test tests/oracGuideRoutes.test.js
// The result depends on the feature flags in the environment, so the browser test
// proposal runs it with each flag on and off. The same table is asserted by the
// backend tests/guideRoles.test.js. Change both together.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { canAccessRoute } from "../src/accessPolicy.js";
import { fleetHseEnabled } from "../src/fleetAndHseFlags.js";
import { procurementEnabled } from "../src/procurementFlags.js";
import { artisanVaultEnabled } from "../src/artisanFlags.js";

const FEATURE_ROUTES = {
  "/procurement": { enabled: procurementEnabled, roles: ["Admin", "Management", "Operations", "Finance", "Procurement & Stores"] },
  "/fleet": { enabled: fleetHseEnabled, roles: ["Admin", "Management", "Operations", "Supervisor", "Finance", "Fleet & Facilities"] },
  "/hse": { enabled: fleetHseEnabled, roles: ["Admin", "Management", "Operations", "Supervisor", "Technician", "HSE & Quality"] },
  "/artisans": { enabled: artisanVaultEnabled, roles: ["Admin", "Management", "Operations", "Supervisor", "Technician", "Human Resources"] }
};
const ALL_12 = ["Admin", "Management", "Sales", "Operations", "Technician", "Supervisor", "Finance", "Client Viewer", "Human Resources", "Procurement & Stores", "Fleet & Facilities", "HSE & Quality"];
const EXEMPT = ["/attendance", "/imports", "/internal-meetings"];

// Core (non-feature) paths the Guide may link per role. Frontend access may be wider; it must never be narrower.
const CORE = {
  Admin: ["/", "/quotations", "/finance", "/internal-requests", "/worksheets", "/kiosk", "/inventory", "/reports", "/job-cards", "/operational-data", "/documents", "/contracts", "/admin"],
  Management: ["/", "/quotations", "/internal-requests", "/worksheets", "/kiosk", "/inventory", "/reports", "/job-cards", "/operational-data", "/documents", "/contracts", "/admin"],
  Sales: ["/", "/service-requests", "/quotations", "/internal-requests", "/worksheets", "/reports", "/job-cards", "/operational-data", "/documents"],
  Operations: ["/", "/service-requests", "/internal-requests", "/worksheets", "/kiosk", "/inventory", "/reports", "/job-cards", "/operational-data", "/documents", "/contracts", "/admin"],
  Technician: ["/", "/internal-requests", "/worksheets", "/job-cards", "/operational-data", "/documents"],
  Supervisor: ["/", "/internal-requests", "/worksheets", "/kiosk", "/reports", "/job-cards", "/operational-data", "/documents"],
  Finance: ["/", "/finance", "/internal-requests", "/reports", "/operational-data", "/documents"],
  "Client Viewer": ["/", "/portal", "/documents", "/contracts"],
  "Human Resources": ["/", "/operational-data", "/documents"],
  "Procurement & Stores": ["/", "/operational-data", "/documents"],
  "Fleet & Facilities": ["/", "/operational-data", "/documents"],
  "HSE & Quality": ["/", "/operational-data", "/documents"]
};

test("every core path the Guide may link is reachable for its role", () => {
  for (const role of ALL_12) for (const route of CORE[role]) assert.equal(canAccessRoute(role, route), true, `${role} ${route}`);
});

test("feature routes match the role list exactly and follow the current feature state", () => {
  for (const [route, { enabled, roles }] of Object.entries(FEATURE_ROUTES)) {
    for (const role of ALL_12) {
      assert.equal(canAccessRoute(role, route), enabled() === true && roles.includes(role), `${role} ${route} (feature ${enabled() ? "on" : "off"})`);
    }
  }
});

test("each specialist role reaches only its own screen of the four feature screens", () => {
  const own = { "Human Resources": "/artisans", "Procurement & Stores": "/procurement", "Fleet & Facilities": "/fleet", "HSE & Quality": "/hse" };
  for (const [role, mine] of Object.entries(own)) {
    for (const route of Object.keys(FEATURE_ROUTES)) {
      if (route !== mine) assert.equal(canAccessRoute(role, route), false, `${role} must not reach ${route}`);
    }
  }
});

test("the Guide link table never names a route the Guide is told to avoid", () => {
  const linkable = new Set([...Object.values(CORE).flat(), ...Object.keys(FEATURE_ROUTES)]);
  for (const route of EXEMPT) assert.ok(!linkable.has(route), route);
});

test("panel still filters every server link through canAccessRoute and never names exempt routes", () => {
  const panel = fs.readFileSync(path.join(process.cwd(), "src/components/AIAssistantPanel.jsx"), "utf8");
  assert.match(panel, /canAccessRoute\(user\.role, link\.path\)/);
  for (const route of EXEMPT) assert.ok(!panel.includes(`"${route}"`), `panel names ${route}`);
});
