import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import meetingsRouter from "../src/modules/internal-meetings/routes.js";
import { persistenceMiddleware } from "../src/persistenceMiddleware.js";
import { createStore } from "../src/store.js";

test("private staff and leadership bookings enforce membership, prevent conflicts and survive retries", async (t) => {
  const users = [
    ["manager", "Management"], ["employee", "Technician"], ["peer", "Finance"],
    ["outsider", "Admin"], ["client", "Client Viewer"], ["inactive", "Operations"]
  ].map(([id, role]) => ({ id, role, name: id, email: id + "@example.invalid", is_active: id !== "inactive" }));

  const directoryPath = mkdtempSync(join(tmpdir(), "orac-internal-meetings-"));
  const file = join(directoryPath, "test.json");
  const snapshot = () => JSON.parse(readFileSync(file, "utf8"));
  const previousEnvironment = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  writeFileSync(file, JSON.stringify({ users, virtual_technical_surveys: [{
    id: "survey-fixture", host_specialist_id: "manager", scheduled_at: "2026-12-13T15:00",
    duration_minutes: 60, status: "SCHEDULED"
  }] }));
  const store = createStore(file);
  t.after(() => {
    if (previousEnvironment === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnvironment;
    unlinkSync(file);
    rmdirSync(directoryPath);
  });

  const app = express();
  app.use(express.json());
  app.use(persistenceMiddleware(store));
  app.use((req, res, next) => {
    req.user = users.find(({ id }) => id === req.get("fixture-actor"));
    next();
  });
  app.use(meetingsRouter);
  app.use((error, req, res, next) => res.status(error.statusCode || 500).json({ message: error.message }));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const root = "http://127.0.0.1:" + server.address().port + "/internal-meetings";

  let clock = Date.parse("2026-12-13T10:00:00Z");
  t.mock.method(Date, "now", () => clock);
  const provider = [];
  const localFetch = globalThis.fetch;
  const previousKey = process.env.DAILY_API_KEY;
  process.env.DAILY_API_KEY = "fictional-test-key";
  t.after(() => {
    if (previousKey === undefined) delete process.env.DAILY_API_KEY;
    else process.env.DAILY_API_KEY = previousKey;
  });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.match(url, /^https:\/\/api\.daily\.co\/v1\/(?:rooms|meeting-tokens)$/);
    const body = JSON.parse(options.body);
    provider.push(body);
    return Response.json(url.endsWith("/rooms")
      ? { name: body.name, url: "https://training.daily.co/" + body.name }
      : { token: "fictional-room-token" });
  });

  async function request(actor, method = "GET", path = "", body) {
    const result = await localFetch(root + path, {
      method, headers: { "fixture-actor": actor, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: result.status, ...(await result.json()) };
  }

  assert.equal((await request("client")).status, 403);
  assert.equal((await request("inactive")).status, 403);
  const directory = await request("employee", "GET", "/attendees");
  assert.deepEqual(directory.data.map(({ id }) => id).sort(), ["manager", "outsider", "peer"]);
  assert.ok(directory.data.every((item) => !("email" in item)));

  const payload = {
    title: "Shift handover", type: "staff", scheduled_at: "2026-12-13T13:00",
    duration_minutes: 60, attendee_ids: ["peer"], request_id: randomUUID()
  };
  const forbidden = await request("employee", "POST", "", { ...payload, type: "leadership" });
  assert.equal(forbidden.status, 403);
  assert.equal((await request("employee", "POST", "", { ...payload, scheduled_at: "2026-02-31T13:00" })).status, 400);
  assert.equal((await request("employee", "POST", "", { ...payload, attendee_ids: ["client"] })).status, 400);

  const bookings = await Promise.all([
    request("employee", "POST", "", payload),
    request("employee", "POST", "", payload)
  ]);
  assert.deepEqual(bookings.map(({ status }) => status).sort(), [200, 201], JSON.stringify(bookings));
  const booked = bookings.find(({ status }) => status === 201);
  assert.equal(bookings[0].data.id, bookings[1].data.id);
  const meeting = booked.data;
  assert.equal(meeting.scheduled_at, "2026-12-13T11:00:00.000Z");
  assert.equal(meeting.organizer.id, "employee");
  assert.equal(provider[0].privacy, "private");
  assert.equal(provider[0].properties.enable_knocking, false);
  assert.equal((await request("employee", "POST", "", payload)).data.id, meeting.id);
  assert.equal((await request("employee", "POST", "", { ...payload, title: "Different" })).status, 409);
  assert.equal(snapshot().internal_meetings.length, 1);
  assert.equal(provider.length, 1);

  const peerList = (await request("peer")).data;
  assert.equal(peerList[0].can_manage, false);
  assert.ok(!JSON.stringify(peerList).includes("daily.co"));
  assert.deepEqual((await request("outsider")).data, []);
  const room = "/" + meeting.id + "/room";
  assert.deepEqual(await request("outsider", "GET", room), await request("outsider", "GET", "/nonexistent/room"));
  assert.equal((await request("outsider", "GET", room)).status, 404);
  assert.equal((await request("peer", "GET", room)).status, 409);
  assert.equal((await request("peer", "POST", "/" + meeting.id + "/cancel")).status, 403);
  assert.equal((await request("manager", "POST", "", { ...payload, request_id: randomUUID() })).status, 409);

  assert.equal((await request("manager", "POST", "", {
    ...payload, scheduled_at: "2026-12-13T15:30", request_id: randomUUID()
  })).status, 409);
  const leadership = await request("manager", "POST", "", {
    ...payload, type: "leadership", scheduled_at: "2026-12-13T14:00", request_id: randomUUID()
  });
  assert.equal(leadership.status, 201, JSON.stringify(leadership));
  const cancel = "/" + leadership.data.id + "/cancel";
  assert.equal((await request("manager", "POST", cancel)).data.status, "cancelled");
  assert.equal((await request("manager", "POST", cancel)).data.status, "cancelled");
  assert.equal((await request("peer")).data.find(({ id }) => id === leadership.data.id).status, "cancelled");
  assert.equal(snapshot().audit_logs.length, 3);

  clock = Date.parse("2026-12-13T11:15:00Z");
  assert.equal((await request("peer", "GET", room)).data.token, "fictional-room-token");
  assert.equal(provider.at(-1).properties.is_owner, false);
  assert.equal((await request("employee", "GET", room)).status, 200);
  assert.equal(provider.at(-1).properties.is_owner, true);
  clock = Date.parse("2026-12-13T12:00:00Z");
  assert.equal((await request("peer", "GET", room)).status, 409);
});
