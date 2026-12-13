import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import router from "../src/router.js";
import { normalizeDb } from "../src/store.js";
import { persistenceMiddleware } from "../src/persistenceMiddleware.js";
import { generateToken } from "../src/middleware/auth.js";
import { previewDueSurveyNotices } from "../src/modules/surveys/noticePreview.js";
import { getVisibleNotifications } from "../src/controllers/notificationController.js";

test("Pilot HTTP · request, triage, appointment, reminder, cancellation and scoped access", async t => {
  // The video provider must always be local in this process.
  const key = process.env.DAILY_API_KEY;
  delete process.env.DAILY_API_KEY;
  t.after(() => { if (key !== undefined) process.env.DAILY_API_KEY = key; });
  const db = normalizeDb({}, { seedDemoRecords: false });
  for (const [id, role, client_id] of [
    ["a", "Admin"], ["f", "Finance"], ["op", "Operations"], ["tech", "Technician"],
    ["host", "Supervisor"], ["other", "Supervisor"], ["cv", "Client Viewer", "client"],
    ["cv2", "Client Viewer", "outside"]
  ]) db.users.push({ id, role, client_id, is_active: true, name: "Fictional " + id, email: id + "@example.invalid",
    ...(id === "tech" ? { worker_ref: "ORW-ABCDEF" } : {}) });
  db.clients.push({ id: "client", name: "Training Client", is_active: true });
  db.clients.push({ id: "outside", name: "Other Client", is_active: true });
  db.mine_sites.push({ id: "site", name: "Training Site", client_id: "client" });
  db.plants.push({ id: "plant", mine_site_id: "site" });
  db.plant_sections.push({ id: "section", plant_id: "plant" });
  db.equipment_tags.push({ id: "tag", plant_section_id: "section", tag_code: "P-101" });
  let writes = 0;
  const store = {
    async read() { return { db, release: {} }; }, async write() { writes++; }, async release() {},
    id: prefix => prefix + "_" + randomUUID(), audit() {}
  };
  const app = express();
  app.use(express.json());
  app.use("/api", persistenceMiddleware(store), router);
  app.use((err, req, res, next) => res.status(err.statusCode || err.status || 500).json({ message: err.message }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => server.close());
  const call = async (id, path, body, status = 200) => {
    const res = await fetch("http://127.0.0.1:" + server.address().port + "/api" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: "Bearer " + generateToken(db.users.find(row => row.id === id)), "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const result = await res.json();
    assert.equal(res.status, status, path + " · " + result.message);
    return result.data;
  };
  await call("tech", "/pastel-batches/check", { invoice_ids: ["missing"] }, 403);
  const checked = await call("f", "/pastel-batches/check", { invoice_ids: ["missing"], period: 12 });
  assert.equal(checked.rejected_count, 1);
  await call("a", "/admin/retention/preview", {});
  await call("f", "/admin/retention/preview", {}, 403);
  assert.equal(writes, 0);
  await call("tech", "/document-data/staff-id-card/tech", undefined, 409);
  await call("a", "/admin/users/tech/staff-id-card/issue", {}, 200);
  const card = await call("tech", "/document-data/staff-id-card/tech");
  assert.equal(card.staff_id, "ORW-ABCDEF");
  await call("host", "/document-data/staff-id-card/tech", undefined, 403);

  const future = days => new Date(Date.now() + days * 86400000).toISOString().slice(0,10) + "T09:00";
  const body = { title: "Survey training", service_need: "Check a fictional conveyor",
    mine_site_id: "site", equipment_tag_id: "tag", scheduled_at: future(5), request_id: randomUUID() };
  const sr = await call("cv", "/surveys/requests", body, 201);
  assert.equal((await call("cv", "/surveys/requests", body)).id, sr.id);
  assert.equal(sr.survey.status, "PENDING");
  await call("cv2", "/surveys/requests", body, 400);
  assert.deepEqual((await call("op", "/service-requests/triage?type=survey")).map(item => item.id), [sr.id]);
  await call("op", "/service-requests/triage?type=invalid", undefined, 400);
  await call("tech", "/surveys/assignments", undefined, 403);
  const path = "/surveys/requests/" + sr.id + "/appointment";
  const booking = { action: "schedule", revision: 0, host_specialist_id: "host", scheduled_at: body.scheduled_at };
  await call("op", path, booking, 409);
  for (const decision of ["acknowledge","accept"]) await call("op", "/service-requests/" + sr.id + "/triage", { decision });
  await call("cv", path, booking, 404);
  const overlap = new Date(Date.parse(body.scheduled_at + ":00+02:00") + 30 * 60_000).toISOString();
  db.virtual_technical_surveys.push({ id: "busy", client_id: "client", equipment_tag_id: "tag",
    host_specialist_id: "other", status: "SCHEDULED", scheduled_at: overlap, duration_minutes: 30 });
  await call("op", path, booking, 409);
  db.virtual_technical_surveys.pop();
  const first = await call("op", path, booking, 201);
  assert.equal((await call("op", path, booking)).id, first.id);
  await call("host", "/internal-work-requests/inbox", undefined, 403);
  assert.deepEqual((await call("host", "/surveys/assignments")).map(row => row.id), [first.id]);
  assert.equal((await call("other", "/surveys/assignments")).length, 0);
  assert.equal((await call("cv2", "/surveys")).length, 0);
  assert.equal((await call("cv", "/surveys"))[0].meeting_room_name, undefined);
  assert.equal(getVisibleNotifications(db, { id: "cv2" }).length, 0);
  assert.equal(getVisibleNotifications(db, { id: "host" }).filter(row => row.type === "survey_assignment").length, 1);
  const seen = new Set();
  const due = now => previewDueSurveyNotices(db.virtual_technical_surveys, { now, seen, reminderHours: 24 });
  assert.deepEqual(due(Date.now()).map(job => job.kind), ["confirmation"]);
  assert.deepEqual(due(Date.now()), []);
  assert.deepEqual(due(Date.parse(first.scheduled_at) - 86400000).map(job => job.kind), ["reminder"]);
  const reminders = (id, now) => getVisibleNotifications(db, { id }, now).filter(n => n.type === "survey_reminder");
  assert.equal(first.survey_number, "VTS-000001");
  const reminderAt = Date.parse(first.scheduled_at) - 86400000;
  assert.equal(reminders("host", reminderAt - 1).length, 0);
  for (const id of ["host", "cv"]) assert.equal(reminders(id, reminderAt).length, 1);
  for (const id of ["other", "cv2", "tech"]) assert.equal(reminders(id, reminderAt).length, 0);
  assert.equal(reminders("host", Date.parse(first.scheduled_at)).length, 0);
  const moved = await call("op", path, { ...booking, revision: 1, scheduled_at: future(7), host_specialist_id: "other" });
  assert.equal(moved.revision, 2);
  const updatedDue = Date.parse(moved.scheduled_at) - 86400000;
  assert.equal(reminders("host", updatedDue).length, 0);
  assert.equal(reminders("other", updatedDue).length, 1);
  assert.equal(reminders("cv", reminderAt).length, 0);
  assert.equal((await call("host", "/surveys/assignments")).length, 0);
  await call("op", path, { action: "cancel", revision: 1 }, 409);
  await call("op", path, { action: "cancel", revision: 2 });
  assert.deepEqual(due(Date.now()), []);
  assert.deepEqual(await call("other", "/surveys/assignments"), []);
  assert.equal(db.virtual_technical_surveys.length, 1);
  assert.equal(reminders("other", updatedDue).length, 0);
  assert.equal(reminders("cv", updatedDue).length, 0);

  const meeting = { title: "Private training", type: "staff", scheduled_at: future(6),
    duration_minutes: 60, attendee_ids: ["tech"], request_id: randomUUID() };
  const scheduled = await call("op", "/internal-meetings", meeting, 201);
  await call("op", "/internal-meetings", meeting);
  const when = Date.parse(scheduled.scheduled_at);
  const notices = (id, now) => getVisibleNotifications(db, { id }, now)
    .filter(n => n.entity_type === "internal_meeting").map(n => n.type);
  assert.deepEqual(notices("tech", when - 86400001), ["meeting_invite"]);
  assert.deepEqual(notices("tech", when - 86400000), ["meeting_reminder","meeting_invite"]);
  assert.deepEqual(notices("op", when - 1), ["meeting_reminder"]);
  assert.deepEqual(notices("a", when - 1), []);
  assert.deepEqual(notices("cv", when - 1), []);
  assert.deepEqual(notices("tech", when), []);
  await call("op", "/internal-meetings/" + scheduled.id + "/cancel", {});
  assert.deepEqual(notices("tech", when - 1), ["meeting_cancelled"]);
  assert.deepEqual(notices("other", when - 1), []);
});
