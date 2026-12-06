// Survey booking: minimum-data lookup and parent/child checks. All data is fictional.
import test from "node:test";
import assert from "node:assert/strict";
import { bookSurvey, getSurveyBookingOptions } from "../src/controllers/surveyController.js";

function world() {
  return {
    users: [
      { id: "u-admin", role: "Admin", name: "Fixture Admin" },
      { id: "u-ops", role: "Operations", name: "Fixture Ops" },
      { id: "u-sup", role: "Supervisor", name: "Fixture Supervisor" },
      { id: "u-sales", role: "Sales", name: "Fixture Sales" },
      { id: "u-tech", role: "Technician", name: "Fixture Technician" },
      { id: "u-client-a", role: "Client Viewer", name: "Fixture Viewer A", client_id: "c-a" }
    ],
    clients: [
      { id: "c-a", name: "Training Client A", email: "private-a@fixture.invalid", primary_sales_owner_id: "u-sales" },
      { id: "c-b", name: "Training Client B", email: "private-b@fixture.invalid" },
      { id: "c-off", name: "Training Client Closed", is_active: false }
    ],
    mine_sites: [
      { id: "s-a-north", client_id: "c-a", name: "Training Site North", location: "Private place A" },
      { id: "s-a-south", client_id: "c-a", name: "Training Site South", location: "Private place A2" },
      { id: "s-a-old", client_id: "c-a", name: "Training Site Retired", is_active: false },
      { id: "s-b-main", client_id: "c-b", name: "Other Client Site" }
    ],
    plants: [
      { id: "p-a-north", mine_site_id: "s-a-north", name: "Training Plant", plant_code: "TP" },
      { id: "p-a-south", mine_site_id: "s-a-south", name: "South Plant", plant_code: "SP" },
      { id: "p-a-old", mine_site_id: "s-a-old", name: "Retired Plant", plant_code: "RP" },
      { id: "p-b", mine_site_id: "s-b-main", name: "Other Plant", plant_code: "OP" }
    ],
    plant_sections: [
      { id: "ps-a-north", plant_id: "p-a-north", name: "Conveyor Line", section_code: "CL" },
      { id: "ps-a-south", plant_id: "p-a-south", name: "Pump House", section_code: "PH" },
      { id: "ps-a-old", plant_id: "p-a-old", name: "Old Section", section_code: "OS" },
      { id: "ps-b", plant_id: "p-b", name: "Other Section", section_code: "XS" }
    ],
    equipment_tags: [
      { id: "eq-a-conv", plant_section_id: "ps-a-north", tag_code: "CV-001", equipment_name: "Conveyor Assembly", status: "active" },
      { id: "eq-a-pump", plant_section_id: "ps-a-south", tag_code: "PS-002", equipment_name: "Pump Skid", status: "active" },
      { id: "eq-a-retired", plant_section_id: "ps-a-north", tag_code: "CV-009", equipment_name: "Retired Roller", is_active: false },
      { id: "eq-a-oldsite", plant_section_id: "ps-a-old", tag_code: "OS-001", equipment_name: "Old Site Item" },
      { id: "eq-b-secret", plant_section_id: "ps-b", tag_code: "XB-900", equipment_name: "Foreign Equipment" }
    ],
    virtual_technical_surveys: [],
    audit_logs: []
  };
}

function call(handler, { userId, body = {}, db = world() }) {
  let status = 200; let data = null;
  const req = {
    user: { id: userId }, body, params: {}, query: {}, db,
    store: { id: (p) => `${p}-${Math.random().toString(36).slice(2, 8)}`, audit() {} }
  };
  const res = { status(c) { status = c; return res; }, json(d) { data = d; return res; } };
  return Promise.resolve(handler(req, res)).then(() => ({ status, data, db }));
}

const future = () => new Date(Date.now() + 3 * 86400000).toISOString();
const booking = (over = {}) => ({
  client_id: "c-a", client_name: "typed name", mine_site: "typed site", mine_site_id: "s-a-north",
  equipment_tag_id: "eq-a-conv", equipment_tag_name: "typed equipment", scheduled_at: future(), duration_minutes: 60,
  host_specialist_id: "u-ops", host_specialist_name: "Fixture Ops", client_engineer_name: "Training Engineer", ...over
});

test("options: Admin sees active clients, sites and equipment only, with minimum fields", async () => {
  const { status, data } = await call(getSurveyBookingOptions, { userId: "u-admin" });
  assert.equal(status, 200);
  assert.deepEqual(data.data.clients.map((c) => c.id).sort(), ["c-a", "c-b"]);
  assert.deepEqual(data.data.sites.map((s) => s.id).sort(), ["s-a-north", "s-a-south", "s-b-main"]);
  assert.deepEqual(data.data.equipment.map((e) => e.id).sort(), ["eq-a-conv", "eq-a-pump", "eq-b-secret"]);
  const text = JSON.stringify(data);
  assert.ok(!/private-a|private-b|Private place/.test(text), "no contact or location data");
  assert.deepEqual(Object.keys(data.data.clients[0]).sort(), ["id", "name"]);
});

test("options: Client Viewer receives only their own client's records", async () => {
  const { data } = await call(getSurveyBookingOptions, { userId: "u-client-a" });
  assert.deepEqual(data.data.clients.map((c) => c.id), ["c-a"]);
  assert.ok(data.data.sites.every((s) => s.client_id === "c-a"));
  assert.ok(data.data.equipment.every((e) => e.client_id === "c-a"));
  assert.ok(!JSON.stringify(data).includes("XB-900"));
});

test("options: Sales receives only portfolio clients; Supervisor allowed; Technician refused", async () => {
  const sales = await call(getSurveyBookingOptions, { userId: "u-sales" });
  assert.deepEqual(sales.data.data.clients.map((c) => c.id), ["c-a"]);
  const sup = await call(getSurveyBookingOptions, { userId: "u-sup" });
  assert.equal(sup.status, 200);
  const tech = await call(getSurveyBookingOptions, { userId: "u-tech" });
  assert.equal(tech.status, 403);
});

test("book: names come from the selected records, not the typed values", async () => {
  const { status, data, db } = await call(bookSurvey, { userId: "u-ops", body: booking() });
  assert.equal(status, 201);
  assert.equal(data.data.client_name, "Training Client A");
  assert.equal(data.data.mine_site, "Training Site North");
  assert.equal(data.data.equipment_tag_name, "Conveyor Assembly");
  assert.equal(data.data.mine_site_id, "s-a-north");
  assert.equal(db.virtual_technical_surveys.length, 1);
});

test("book: equipment from another client is refused with a generic message and nothing is saved", async () => {
  const { status, data, db } = await call(bookSurvey, { userId: "u-ops", body: booking({ equipment_tag_id: "eq-b-secret", mine_site_id: undefined }) });
  assert.equal(status, 400);
  assert.equal(data.code, "EQUIPMENT_NOT_ELIGIBLE");
  assert.ok(!/XB-900|Foreign/.test(JSON.stringify(data)), "does not reveal the other client's equipment");
  assert.equal(db.virtual_technical_surveys.length, 0);
});

test("book: site from another client, equipment at a different site, and retired records are refused", async () => {
  const cases = [
    [{ mine_site_id: "s-b-main", equipment_tag_id: undefined }, "SITE_CLIENT_MISMATCH"],
    [{ equipment_tag_id: "eq-a-pump" }, "EQUIPMENT_SITE_MISMATCH"],
    [{ mine_site_id: "s-a-old", equipment_tag_id: undefined }, "SITE_INACTIVE"],
    [{ equipment_tag_id: "eq-a-retired" }, "EQUIPMENT_NOT_ELIGIBLE"],
    [{ equipment_tag_id: "eq-a-oldsite", mine_site_id: undefined }, "EQUIPMENT_NOT_ELIGIBLE"],
    [{ client_id: "c-off", mine_site_id: undefined, equipment_tag_id: undefined }, "CLIENT_INACTIVE"]
  ];
  for (const [over, code] of cases) {
    const body = booking(over);
    for (const key of Object.keys(body)) if (body[key] === undefined) { delete body[key]; if (key === "equipment_tag_id") { body.equipment_tag_id = "TYPED-ID"; } }
    const { status, data } = await call(bookSurvey, { userId: "u-admin", body });
    assert.equal(status, 400, code);
    assert.equal(data.code, code);
  }
});

test("book: Client Viewer cannot book for another client", async () => {
  const { status } = await call(bookSurvey, { userId: "u-client-a", body: booking({ client_id: "c-b", mine_site_id: "s-b-main", equipment_tag_id: "eq-b-secret" }) });
  assert.equal(status, 403);
});

test("book: identifiers that do not resolve keep the earlier typed behaviour", async () => {
  const { status, data } = await call(bookSurvey, { userId: "u-ops", body: booking({ client_id: "c-legacy", client_name: "Typed Client", mine_site_id: undefined, equipment_tag_id: "TAG-TYPED-1", equipment_tag_name: "Typed Pump", mine_site: "Typed Site" }) });
  assert.equal(status, 201);
  assert.equal(data.data.client_name, "Typed Client");
  assert.equal(data.data.equipment_tag_name, "Typed Pump");
});

test("booking applies the Sales portfolio to directory and legacy submissions", async () => {
  const own = await call(bookSurvey, { userId: "u-sales", body: booking({ booking_source: "directory" }) });
  assert.equal(own.status, 201);
  const foreign = { client_id: "c-b", mine_site_id: "s-b-main", equipment_tag_id: "eq-b-secret" };
  for (const payload of [
    booking({ ...foreign, booking_source: "directory" }),
    booking({ ...foreign, mine_site_id: undefined }),
    booking({ client_id: "missing-client", mine_site_id: undefined })
  ]) {
    const { status, data, db } = await call(bookSurvey, { userId: "u-sales", body: payload });
    assert.equal(status, 403);
    assert.equal(data.code, "CLIENT_NOT_ELIGIBLE");
    assert.equal(db.virtual_technical_surveys.length, 0);
  }
});

test("directory booking refuses missing or stale selections instead of treating them as typed text", async () => {
  for (const [override, code] of [
    [{ client_id: "removed-client" }, "CLIENT_NOT_ELIGIBLE"],
    [{ mine_site_id: undefined }, "SITE_REQUIRED"],
    [{ mine_site_id: "removed-site" }, "SITE_CLIENT_MISMATCH"],
    [{ equipment_tag_id: "removed-equipment" }, "EQUIPMENT_NOT_ELIGIBLE"]
  ]) {
    const { status, data, db } = await call(bookSurvey, {
      userId: "u-ops", body: booking({ booking_source: "directory", ...override })
    });
    assert.equal(status, 400);
    assert.equal(data.code, code);
    assert.equal(db.virtual_technical_surveys.length, 0);
  }
});
