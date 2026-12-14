import test from "node:test";
import assert from "node:assert/strict";
import { staffCardAssetsForWrite, snapshotStaffCard, staffCardVerificationStatus, validStaffCardExpiry, normalizeStaffCardPhoto } from "../src/staffCardAssets.js";
import { getStaffCardSettings, saveStaffCardSettings, verifyStaffCard } from "../src/controllers/staffCardAssetsController.js";

const now = new Date("2026-12-13T22:15:00Z");
const request = (world, user, body = {}) => ({ db: world, user: { id: user }, params: { id: "tech" }, body,
  store: { audit: (...args) => world.events.push(args.slice(1)) } });
const reply = () => ({
  statusCode: 200, headers: {},
  setHeader(name, value) { this.headers[name] = value; },
  status(status) { this.statusCode = status; return this; },
  json(data) { this.body = data; return this; }
});
const data = () => ({ users: [
  { id: "admin", role: "Admin", is_active: true },
  { id: "tech", role: "Technician", is_active: true, worker_ref: "ORW-31K7W4" },
  { id: "customer", role: "Client Viewer", is_active: true, worker_ref: "ORW-31K7W5" }
], events: [] });

test("Staff card expiry uses the Harare calendar and rejects nonexistent dates", () => {
  assert.equal(validStaffCardExpiry("2026-12-13", now), false);
  assert.equal(validStaffCardExpiry("2026-12-14", now), true);
  assert.equal(validStaffCardExpiry("2027-02-29", now), false);
  assert.equal(validStaffCardExpiry(null, now), true);
});

test("portrait validation refuses remote images, PDFs, SVG and arbitrary bytes disguised as JPEG", () => {
  for (const value of [
    "https://example.invalid/picture.jpg", "data:application/pdf;base64,AAAA",
    "data:image/svg+xml;base64,AAAA", "data:image/jpeg;base64,QUJD", "data:image/jpeg;base64," + "A".repeat(200000)
  ]) assert.equal(normalizeStaffCardPhoto(value), undefined);
});

test("card settings do not change existing printed expiry until reissue, and verification reports only status", () => {
  const world = data();
  const card = staffCardAssetsForWrite(world, "tech");
  card.expires_on = "2099-12-31";
  snapshotStaffCard(world, "tech");
  const prior = card.issued.code;
  const res = reply();
  saveStaffCardSettings(request(world, "admin", { photo_data_url: null, expires_on: null }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(card.expires_on, null);
  assert.equal(card.issued.expires_on, "2099-12-31");
  assert.equal(world.events.length, 1);
  assert.deepEqual(world.events[0].slice(-1)[0], { has_photo: false, expires_on: null, attendance_enabled: false });
  snapshotStaffCard(world, "tech");
  const next = card.issued.code;
  assert.notEqual(prior, next);
  const verification = reply();
  verifyStaffCard(request(world, "admin", { code: prior }), verification);
  assert.deepEqual(verification.body.data, { status: "Superseded" });
  assert.equal(verification.headers["Cache-Control"], "no-store");
  assert.equal(staffCardVerificationStatus(world, next, now), "Valid");
  card.issued.expires_on = "2026-12-13";
  assert.equal(staffCardVerificationStatus(world, next, now), "Expired");
  world.users[1].is_active = false;
  assert.equal(staffCardVerificationStatus(world, next, now), "Void");
});

test("Admin attendance setting applies at reissue and accepts missing fields from older settings clients", () => {
  const world = data();
  const card = staffCardAssetsForWrite(world, "tech");
  snapshotStaffCard(world, "tech", +now);
  assert.equal(card.issued.attendance_expires_at, null);
  const res = reply();
  saveStaffCardSettings(request(world, "admin", {
    photo_data_url: null, expires_on: null, attendance_enabled: true
  }), res);
  assert.equal(res.body.data.attendance_enabled, true);
  assert.equal(card.issued.attendance_expires_at, null);
  saveStaffCardSettings(request(world, "admin", { photo_data_url: null, expires_on: null }), reply());
  assert.equal(card.attendance_enabled, true);
  snapshotStaffCard(world, "tech", +now);
  assert.equal(card.issued.attendance_expires_at, "2027-06-11T22:15:00.000Z");

  world.users[1].role = "Supervisor";
  const refused = reply();
  saveStaffCardSettings(request(world, "admin", {
    photo_data_url: null, expires_on: null, attendance_enabled: true
  }), refused);
  assert.equal(refused.statusCode, 400);
});

test("non-admins cannot read settings or verify a Staff Card", () => {
  const world = data();
  assert.throws(() => getStaffCardSettings(request(world, "tech"), reply()), /permission|not allowed|cannot/i);
  assert.throws(() => verifyStaffCard(request(world, "customer", { code: "SID1-00112233445566778899" }), reply()), /permission|not allowed|cannot/i);
});
