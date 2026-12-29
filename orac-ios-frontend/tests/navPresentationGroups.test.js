import test from "node:test";
import assert from "node:assert/strict";

// The three switches whose menus the hosted staging portal shows. Set before the modules load.
process.env.VITE_ORAC_FLEET_HSE_SUBSYSTEM = "enabled";
process.env.VITE_ORAC_PROCUREMENT_SUBSYSTEM = "enabled";
process.env.VITE_ORAC_ARTISAN_VAULT_SUBSYSTEM = "enabled";

const { ROLES, canAccessRoute } = await import("../src/accessPolicy.js");
const { sidebarGroups } = await import("../src/navModel.js");

const ALL_ROLES = [...Object.values(ROLES), "Human Resources", "Procurement & Stores", "Fleet & Facilities", "HSE & Quality"];

// The pages the four phone tabs opened before the sidebar groups were merged (def5cce, same switches).
const PHONE_TABS = {
  Admin: ["/", "/quotations", "/job-cards", "/fleet"],
  Management: ["/", "/quotations", "/reports", "/job-cards"],
  Sales: ["/", "/quotations", "/job-cards", "/reports"],
  Finance: ["/", "/finance", "/procurement", "/reports"],
  Operations: ["/", "/job-cards", "/service-requests", "/fleet"],
  Supervisor: ["/", "/worksheets", "/fleet", "/reports"],
  Technician: ["/", "/job-cards", "/internal-requests", "/hse"],
  "Client Viewer": ["/", "/portal"],
  "Human Resources": ["/", "/employment", "/internal-requests", "/office-report"],
  "Procurement & Stores": ["/", "/procurement", "/internal-requests", "/office-report"],
  "Fleet & Facilities": ["/", "/fleet", "/internal-requests", "/office-report"],
  "HSE & Quality": ["/", "/hse", "/internal-requests", "/office-report"]
};

test("merged sidebar groups: five or fewer per role; Admin keeps its separate last tools group", () => {
  for (const role of ALL_ROLES) {
    const groups = sidebarGroups(role);
    if (role === ROLES.ADMIN) {
      assert.ok(groups.length <= 6, `${role}: ${groups.length} groups`);
      assert.equal(groups.at(-1).id, "more-tools");
    } else {
      assert.ok(groups.length <= 5, `${role}: ${groups.length} groups (${groups.map((g) => g.label).join(", ")})`);
    }
    assert.equal(new Set(groups.map((g) => g.id)).size, groups.length, `${role}: duplicate group id`);
    assert.ok(groups.every((g) => g.items.length > 0), `${role}: empty group shown`);
  }
});

test("merging groups moves links without adding, dropping or repeating any", () => {
  for (const role of ALL_ROLES) {
    const links = sidebarGroups(role).flatMap((g) => g.items.map((i) => i.path));
    assert.equal(new Set(links).size, links.length, `${role}: a link appears twice`);
    for (const path of links) assert.ok(canAccessRoute(role, path), `${role}: ${path} is not allowed`);
  }
});

test("the phone tabs still open the same pages for every role", () => {
  for (const role of ALL_ROLES) {
    const tabs = sidebarGroups(role).slice(0, 4).map((g) => g.items[0].path);
    assert.deepEqual(tabs, PHONE_TABS[role], role);
  }
});

test("groups are not merged when merging would take away a phone tab (Finance with every switch off)", () => {
  // The flags are read on each call, so they can be switched off for this check and restored after.
  const FLAGS = Object.keys(process.env).filter((name) => /^VITE_(ORAC|TIMESHEET)_/.test(name));
  const saved = Object.fromEntries(FLAGS.map((name) => [name, process.env[name]]));
  try {
    for (const name of FLAGS) delete process.env[name];
    const finance = sidebarGroups(ROLES.FINANCE);
    // def5cce with no switches on: Workspace, Commercial, Reports, Office records -> four tabs, the last one Bills.
    assert.deepEqual(finance.slice(0, 4).map((g) => g.items[0].path), ["/", "/finance", "/reports", "/bills"]);
    assert.ok(finance.some((g) => g.id === "office"), "Office records stays its own group here");
  } finally {
    Object.assign(process.env, saved);
  }
});

test("a group holding only Internal Requests is named Requests; merged groups use plain names", () => {
  const tech = sidebarGroups(ROLES.TECHNICIAN);
  assert.equal(tech.find((g) => g.id === "commercial").label, "Requests");
  const ops = sidebarGroups(ROLES.OPERATIONS);
  assert.deepEqual(ops.find((g) => g.id === "safety-assets").items.map((i) => i.path), ["/fleet", "/hse", "/artisans", "/inventory", "/procurement"]);
  assert.equal(ops.find((g) => g.id === "safety-assets").label, "Safety and Assets");
  // One name everywhere: merged (with Inventory) or not, every role sees "Safety and Assets".
  for (const role of ALL_ROLES) {
    const group = sidebarGroups(role).find((g) => g.id === "safety-assets");
    if (group) assert.equal(group.label, "Safety and Assets", role);
  }
  const admin = sidebarGroups(ROLES.ADMIN);
  assert.deepEqual(admin.find((g) => g.id === "reports").items.map((i) => i.path), ["/reports", "/employment", "/office-report", "/daily-timesheets", "/contractor-logs"]);
  // A role with only one member of a merge keeps that group exactly as before.
  assert.equal(sidebarGroups("Procurement & Stores").find((g) => g.id === "inventory").label, "Inventory");
  assert.equal(sidebarGroups("Fleet & Facilities").find((g) => g.id === "office").label, "Office records");
});
