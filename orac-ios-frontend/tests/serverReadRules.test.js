import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  COLLECTION_READ_ROLES, INTERNAL_REQUEST_INBOX_ROLES, INTERNAL_REQUEST_OUTBOX_ROLES, INTERNAL_REQUEST_SENDER_ROLES,
  SURVEY_ASSIGNEE_ROLES, canReadCollection
} from "../src/serverReadRules.js";

const backend = (path) => readFileSync(new URL(`../../orac-backend/${path}`, import.meta.url), "utf8");
const front = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const ROLE_NAMES = { ADMIN: "Admin", MANAGEMENT: "Management", SALES: "Sales", FINANCE: "Finance", OPERATIONS: "Operations",
  SUPERVISOR: "Supervisor", TECHNICIAN: "Technician", CLIENT_VIEWER: "Client Viewer", PROCUREMENT: "Procurement & Stores" };
const rolesIn = (list) => [...list.matchAll(/roles\.([A-Z_]+)/g)].map((m) => ROLE_NAMES[m[1]] || m[1]).sort();
const sorted = (list) => [...list].sort();

test("collection read rules match the server's own list", () => {
  const source = backend("src/controllers/coreController.js");
  for (const name of Object.keys(COLLECTION_READ_ROLES)) {
    const line = source.match(new RegExp(`^\\s*${name}: \\[([^\\]]*)\\]`, "m"));
    assert.ok(line, `${name} read rule not found in coreController.js`);
    assert.deepEqual(sorted(COLLECTION_READ_ROLES[name]), rolesIn(line[1]), name);
  }
});

test("internal request rules match the server's permissions", () => {
  const source = backend("src/permissions.js");
  const rule = (name) => rolesIn(source.match(new RegExp(`${name}: \\[([^\\]]*)\\]`))[1]);
  assert.deepEqual(sorted(INTERNAL_REQUEST_SENDER_ROLES), rule("createInternalWorkRequest"));
  assert.deepEqual(sorted(INTERNAL_REQUEST_OUTBOX_ROLES), rule("viewInternalWorkRequestOutbox"));
  assert.deepEqual(sorted(INTERNAL_REQUEST_INBOX_ROLES), rule("viewInternalWorkRequestInbox"));
});

test("survey assignment roles match the server", () => {
  const source = backend("src/modules/surveys/appointments.js");
  const list = source.match(/export function mySurveyAssignments[\s\S]*?\[([^\]]*)\]\.includes\(actor\.role\)/)[1];
  assert.deepEqual(sorted(SURVEY_ASSIGNEE_ROLES), sorted([...list.matchAll(/"([^"]+)"/g)].map((m) => m[1])));
});

test("only Admin reads the user list; sites and equipment stay with Admin, Management and Operations", () => {
  assert.equal(canReadCollection("Admin", "users"), true);
  for (const role of ["Management", "Operations", "Supervisor", "Technician"]) assert.equal(canReadCollection(role, "users"), false, role);
  for (const role of ["Supervisor", "Technician"]) {
    assert.equal(canReadCollection(role, "mine_sites"), false, role);
    assert.equal(canReadCollection(role, "equipment_tags"), false, role);
  }
  assert.equal(canReadCollection("Admin", "unknown_collection"), false);
});

test("the home page asks for names only where the server allows it", () => {
  const page = front("src/pages/DashboardPage.jsx");
  assert.match(page, /canLoadOperationalData && canReadCollection\(role, "mine_sites"\) \? readSites : null/);
  assert.match(page, /canLoadOperationalData && canReadCollection\(role, "equipment_tags"\) \? readEquipment : null/);
  assert.match(page, /canLoadOperationalData && canReadCollection\(role, "users"\) \? readWorkers : null/);
});

test("Internal Requests skips what the role is refused, and still handles a refusal", () => {
  const page = front("src/pages/InternalRequestsPage.jsx");
  assert.match(page, /if \(!mayAsk\("options"\)\) \{ setOptionsState\(\{ loading: false, error: "", forbidden: true \}\); return; \}/);
  assert.match(page, /if \(!mayAsk\(kind\)\) \{ setList\(\{ items: \[\], loading: false, loaded: true, error: "", forbidden: true \}\); return; \}/);
  assert.match(page, /forbidden: isForbidden\(err\)/, "a server refusal is still handled");
  assert.match(page, /surveysEnabled\(\) && SURVEY_ASSIGNEE_ROLES\.includes\(role\) && !inbox\.loading && <SurveyAssignmentList \/>/);
});

test("every HR employment field has a visible label", () => {
  const panel = front("src/features/office-directory/HrEmploymentPanel.jsx");
  for (const [id, label] of [["staff-id", "Staff ID"], ["starts-on", "Start date"], ["ends-on", "End date \\(if known\\)"], ["status", "Status"], ["type", "Employment type"], ["note", "HR note \\(private\\)"]]) {
    assert.match(panel, new RegExp(`<Field id="hr-employment-${id}" label="${label}"><(Input|Select) id="hr-employment-${id}"`), id);
  }
  assert.doesNotMatch(panel, /placeholder="Staff ID"|aria-label="Starts on"/);
});
