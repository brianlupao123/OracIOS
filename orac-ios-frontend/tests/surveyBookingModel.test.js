import test from "node:test";
import assert from "node:assert/strict";
import { normaliseOptions, clientChoices, siteChoices, equipmentChoices, selectClient, selectSite, selectEquipment, reconcileSelection, emptyMessage, validateBooking, toPayload } from "../src/pages/surveyBookingModel.js";

const options = normaliseOptions({ success: true, data: {
  clients: [{ id: "c1", name: "Training Client A" }, { id: "c2", name: "Training Client B" }],
  sites: [{ id: "s1", client_id: "c1", name: "North" }, { id: "s2", client_id: "c1", name: "South" }, { id: "s3", client_id: "c2", name: "Other" }],
  equipment: [{ id: "e1", site_id: "s1", client_id: "c1", tag_code: "CV-1", name: "Conveyor", area: "Line 1" }, { id: "e3", site_id: "s3", client_id: "c2", tag_code: "X-1", name: "Foreign" }]
} });
const blank = { client_id: "", client_name: "", mine_site_id: "", mine_site: "", equipment_tag_id: "", equipment_tag_name: "", scheduled_at: "", duration_minutes: 60, host_specialist_id: "u1", host_specialist_name: "Host", client_engineer_name: "", client_engineer_email: "" };

test("normaliseOptions tolerates missing or malformed responses", () => {
  assert.deepEqual(normaliseOptions(null), { clients: [], sites: [], equipment: [] });
  assert.deepEqual(normaliseOptions({ data: { clients: "x" } }).clients, []);
});

test("children are limited to the chosen parent", () => {
  assert.deepEqual(siteChoices(options, "c1").map((s) => s.value), ["s1", "s2"]);
  assert.deepEqual(siteChoices(options, ""), []);
  assert.deepEqual(equipmentChoices(options, "s1").map((e) => e.value), ["e1"]);
  assert.equal(equipmentChoices(options, "s1")[0].hint, "CV-1 · Line 1");
  assert.equal(clientChoices(options).length, 2);
});

test("changing the client clears site and equipment; changing the site clears equipment", () => {
  let f = selectClient(blank, options, "c1");
  f = selectSite(f, options, "s1");
  f = selectEquipment(f, options, "e1");
  assert.equal(f.equipment_tag_name, "Conveyor");
  const sameSite = selectSite(f, options, "s1");
  assert.equal(sameSite.equipment_tag_id, "e1", "re-picking the same site keeps equipment");
  assert.equal(selectSite(f, options, "s2").equipment_tag_id, "");
  const other = selectClient(f, options, "c2");
  assert.equal(other.mine_site_id, ""); assert.equal(other.equipment_tag_id, ""); assert.equal(other.client_name, "Training Client B");
});

test("reconcile drops stale selections and reports which", () => {
  const f = { ...blank, client_id: "c1", client_name: "x", mine_site_id: "s1", equipment_tag_id: "e1" };
  const shrunk = { ...options, equipment: [] };
  const r = reconcileSelection(f, shrunk);
  assert.deepEqual(r.cleared, ["equipment"]);
  assert.equal(r.form.mine_site_id, "s1");
  const gone = reconcileSelection(f, { clients: [], sites: [], equipment: [] });
  assert.deepEqual(gone.cleared, ["client"]);
  assert.equal(gone.form.mine_site_id, "");
});

test("empty messages explain the cause", () => {
  assert.match(emptyMessage({ clients: [], sites: [], equipment: [] }, blank, "client"), /No active clients/);
  assert.match(emptyMessage(options, blank, "site"), /Choose a client first/);
  assert.match(emptyMessage(options, { ...blank, client_id: "c2", mine_site_id: "s3" }, "equipment"), /^$/);
  assert.match(emptyMessage(options, { ...blank, client_id: "c1", mine_site_id: "s2" }, "equipment"), /no active equipment/);
});

test("validation lists each missing field once, in form order, with Zimbabwe time rule", () => {
  const now = Date.parse("2026-12-05T10:00:00+02:00");
  const errs = validateBooking(blank, now);
  assert.deepEqual(errs.map((e) => e.field), ["client_id", "mine_site_id", "equipment_tag_id", "scheduled_at", "client_engineer_name"]);
  const past = validateBooking({ ...blank, client_id: "c1", mine_site_id: "s1", equipment_tag_id: "e1", client_engineer_name: "A", scheduled_at: "2026-12-05T09:30" }, now);
  assert.equal(past.length, 1); assert.match(past[0].message, /future/);
  const ok = validateBooking({ ...blank, client_id: "c1", mine_site_id: "s1", equipment_tag_id: "e1", client_engineer_name: "A", scheduled_at: "2026-12-05T12:30" }, now);
  assert.equal(ok.length, 0);
});

test("payload trims the engineer name and omits an empty email", () => {
  const p = toPayload({ ...blank, client_engineer_name: "  Ann  ", client_engineer_email: " " });
  assert.equal(p.client_engineer_name, "Ann"); assert.ok(!("client_engineer_email" in p));
  assert.equal(toPayload({ ...blank, client_engineer_name: "A", client_engineer_email: " a@fixture.invalid " }).client_engineer_email, "a@fixture.invalid");
});
