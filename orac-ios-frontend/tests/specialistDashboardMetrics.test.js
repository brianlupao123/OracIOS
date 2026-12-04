import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadSpecialistDashboardMetrics } from "../src/lib/specialistDashboardMetrics.js";

const summaries = {
  "/procurement": { pending_prs: 3, low_stock_items: 99, po_committed_usd: 2123 },
  "/fleet": { total_vehicles: 12, available_vehicles: 10, vid_expired_lockouts: 5 },
  "/hse": { passed_ppe_inspections: 4, open_incidents: 0, total_incidents: 9 },
  "/artisans": { total_qualifications: 25, expiring_urgent_30: 2, expiring_within_30_days: 99 }
};

test("each specialist role fetches only its summary and takes only the matching metric fields", async () => {
  const cases = [
    ["Procurement & Stores", "/procurement", { pendingRequisitions: 3 }],
    ["Fleet & Facilities", "/fleet", { fleetVehicles: 12 }],
    ["HSE & Quality", "/hse", { passedPpeInspections: 4, openIncidents: 0 }],
    ["Human Resources", "/artisans", { qualifications: 25, expiringQualifications: 2 }]
  ];

  for (const [role, expectedPath, expectedCounts] of cases) {
    const requests = [];
    const readers = Object.fromEntries(Object.entries(summaries).map(([path, response]) => [
      path, async () => { requests.push(path); return response; }
    ]));
    const checkedPaths = [];
    const result = await loadSpecialistDashboardMetrics(role, (path) => {
      checkedPaths.push(path);
      return true;
    }, readers);
    assert.deepEqual(checkedPaths, [expectedPath], role);
    assert.deepEqual(requests, [expectedPath], role);
    assert.deepEqual(result, expectedCounts, role);
  }
});

test("non-specialist and denied roles make no specialist summary request", async () => {
  const calls = [];
  const readers = { "/fleet": async () => { calls.push("/fleet"); } };
  for (const role of ["Client Viewer", "Admin", "Operations", "constructor"]) {
    assert.deepEqual(await loadSpecialistDashboardMetrics(role, () => true, readers), {});
  }
  assert.deepEqual(await loadSpecialistDashboardMetrics("Fleet & Facilities", () => false, readers), {});
  assert.deepEqual(calls, []);
});

test("missing, invalid or failed summaries do not fabricate zeroes", async () => {
  const load = (read) => loadSpecialistDashboardMetrics("HSE & Quality", () => true, { "/hse": read });
  assert.deepEqual(await load(async () => ({ passed_ppe_inspections: "0", open_incidents: 0 })), { openIncidents: 0 });
  assert.deepEqual(await load(async () => ({ passed_ppe_inspections: null, open_incidents: -1 })), {});
  assert.deepEqual(await load(async () => undefined), {});
  assert.deepEqual(await load(async () => { throw new Error("Unavailable"); }), {});
});

test("specialist dashboards do not request field collections or link to disabled specialist pages", () => {
  const dashboard = readFileSync(new URL("../src/pages/DashboardPage.jsx", import.meta.url), "utf8");
  const fieldRoles = dashboard.match(/const OPERATIONAL_DASHBOARD_ROLES = (\[[^\]]+\]);/);
  assert.ok(fieldRoles);
  assert.deepEqual(JSON.parse(fieldRoles[1]), ["Admin", "Management", "Operations", "Supervisor", "Technician"]);
  assert.match(dashboard, /useDashboardRead\(canLoadOperationalData \? readDispatches : null\)/);
  assert.match(dashboard, /useDashboardRead\(canLoadOperationalData \? readWorksheets : null\)/);
  const shared = readFileSync(new URL("../src/features/dashboard/portalDashboardReads.js", import.meta.url), "utf8");
  assert.match(shared, /!canAccessRoute\(role, specialistPath\)\) return null/);
  assert.match(dashboard, /read=\{specialistRead\} label="workspace counts"/);
});
