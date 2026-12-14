import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "../src/store.js";
import { persistenceMiddleware } from "../src/persistenceMiddleware.js";
import attendanceRoutes from "../src/attendance/routes.js";
import commercialRoutes from "../src/modules/commercial/routes.js";
import { verifyChain } from "../src/attendance/eventStore.js";

const PINS = { t1: "482915", t2: "730184" };
let server, base, dir, store, file;

async function api(method, path, { user, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...(user ? { "x-test-user": user } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, headers: res.headers, body: await res.json() };
}

const disk = () => JSON.parse(readFileSync(file, "utf8"));

test.before(async () => {
  process.env.ORAC_ATTENDANCE_ENABLED = "enabled";
  dir = mkdtempSync(join(tmpdir(), "attendance-scope-"));
  file = join(dir, "db.json");
  store = createStore(file);

  const { db, release } = await store.read();
  db.users.push(
    { id: "u_tech2", name: "Tech Two", email: "tech2@orac.co.zw", role: "Technician", trade: "Welder", is_active: true },
    { id: "u_sup2", name: "Supervisor Two", email: "sup2@orac.co.zw", role: "Supervisor", is_active: true }
  );
  db.clients.push({ id: "c_test", name: "Test Mine", client_type: "permanent", is_active: true });
  db.quotes.push({ id: "q_1", client_id: "c_test", status: "PO_Verified", sales_owner_id: "u_sales", currency: "USD" });
  db.dispatch_cards.push(
    { id: "d_active_1", dispatch_number: "JOB-A1", quotation_id: "q_1", status: "active", assigned_technician_ids: ["u_tech"], assigned_supervisor_id: "u_supervisor", scheduled_start: "2026-11-30" },
    { id: "d_active_2", dispatch_number: "JOB-A2", quotation_id: "q_1", status: "active", assigned_technician_ids: ["u_tech2"], assigned_supervisor_id: "u_sup2", scheduled_start: "2026-11-30" },
    { id: "d_completed", dispatch_number: "JOB-C1", quotation_id: "q_1", status: "completed", assigned_technician_ids: ["u_tech"], assigned_supervisor_id: "u_supervisor" },
    { id: "d_invoiced", dispatch_number: "JOB-I1", quotation_id: "q_1", status: "active", assigned_technician_ids: ["u_tech"], assigned_supervisor_id: "u_supervisor" }
  );
  db.invoices.push({ id: "inv_i1", dispatch_card_id: "d_invoiced", status: "Issued" });
  store.write(db, release);

  const app = express();
  app.use(express.json());
  app.use(persistenceMiddleware(store));
  app.use((req, res, next) => {
    const id = req.headers["x-test-user"];
    const user = req.db.users.find((u) => u.id === id && u.is_active !== false);
    if (!user) return res.status(401).json({ success: false, message: "Unauthorized." });
    req.user = { id: user.id, role: user.role, is_active: true };
    next();
  });
  app.use(attendanceRoutes);
  app.use(commercialRoutes);
  app.use((err, req, res, _next) => res.status(err.status || 500).json({ success: false, message: err.message }));
  await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((r) => server.close(r));
  rmSync(dir, { recursive: true, force: true });
  delete process.env.ORAC_ATTENDANCE_ENABLED;
});

let badge1, badge2, event1, event2;

test("flag OFF refuses permitted callers across new attendance endpoints with 409 FEATURE_DISABLED and unpermitted callers with 403", async () => {
  delete process.env.ORAC_ATTENDANCE_ENABLED;
  try {
    for (const [method, path, user, body] of [
      ["GET", "/attendance/dispatches", "u_tech"],
      ["GET", "/attendance/technicians", "u_ops"],
      ["GET", "/attendance/events", "u_supervisor"],
      ["GET", "/attendance/history", "u_tech"],
      ["POST", "/attendance/events/aev_missing/review", "u_supervisor", { status: "acknowledged", note: "checked shift" }],
      ["GET", "/attendance/timesheet-evidence?dispatch_card_id=d_active_1", "u_tech"]
    ]) {
      const r = await api(method, path, { user, body });
      assert.equal(r.status, 409, `${method} ${path}`);
      assert.equal(r.body.code, "FEATURE_DISABLED");
    }
    assert.equal((await api("GET", "/attendance/events", { user: "u_finance" })).status, 403);
    assert.equal((await api("GET", "/attendance/technicians", { user: "u_supervisor" })).status, 403);
    assert.equal((await api("POST", "/attendance/events/aev_missing/review", { user: "u_ops", body: { status: "acknowledged", note: "ops cannot review" } })).status, 403);
  } finally {
    process.env.ORAC_ATTENDANCE_ENABLED = "enabled";
  }
});

test("dispatches picker returns only active non-invoiced dispatches assigned to the caller", async () => {
  const t1 = await api("GET", "/attendance/dispatches", { user: "u_tech" });
  assert.equal(t1.status, 200);
  assert.deepEqual(t1.body.data.dispatches.map((d) => d.id), ["d_active_1"]);

  const sup1 = await api("GET", "/attendance/dispatches", { user: "u_supervisor" });
  assert.equal(sup1.status, 200);
  assert.deepEqual(sup1.body.data.dispatches.map((d) => d.id), ["d_active_1"]);

  const techList = await api("GET", "/attendance/technicians", { user: "u_ops" });
  assert.equal(techList.status, 200);
  assert.ok(techList.body.data.some((t) => t.id === "u_tech"));
  assert.equal(JSON.stringify(techList.body).includes("@"), false);
});

test("role-scoped history, active dispatch clock-in/out, Supervisor immutable review, and Timesheet evidence bridge", async () => {
  badge1 = (await api("POST", "/attendance/badges", { user: "u_ops", body: { technician_id: "u_tech" } })).body.data.token;
  badge2 = (await api("POST", "/attendance/badges", { user: "u_ops", body: { technician_id: "u_tech2" } })).body.data.token;
  assert.equal((await api("POST", "/attendance/pin", { user: "u_tech", body: { pin: PINS.t1 } })).status, 200);
  assert.equal((await api("POST", "/attendance/pin", { user: "u_tech2", body: { pin: PINS.t2 } })).status, 200);

  // Unrostered & inactive dispatch attempts fail closed
  const badRoster = await api("POST", "/attendance/clock-in", {
    user: "u_tech", body: { badge_token: badge1, pin: PINS.t1, client_event_id: randomUUID(), dispatch_card_id: "d_active_2" }
  });
  assert.deepEqual([badRoster.status, badRoster.body.code], [403, "ATTENDANCE_NOT_ON_DISPATCH_ROSTER"]);

  const badInactive = await api("POST", "/attendance/clock-in", {
    user: "u_tech", body: { badge_token: badge1, pin: PINS.t1, client_event_id: randomUUID(), dispatch_card_id: "d_completed" }
  });
  assert.deepEqual([badInactive.status, badInactive.body.code], [409, "ATTENDANCE_DISPATCH_INACTIVE"]);

  // Valid clock-in & clock-out for u_tech on d_active_1, and u_tech2 on d_active_2
  const in1 = await api("POST", "/attendance/clock-in", {
    user: "u_tech", body: { badge_token: badge1, pin: PINS.t1, client_event_id: randomUUID(), dispatch_card_id: "d_active_1" }
  });
  assert.equal(in1.status, 201);
  event1 = in1.body.data.event;

  const in2 = await api("POST", "/attendance/clock-in", {
    user: "u_sup2", body: { badge_token: badge2, pin: PINS.t2, client_event_id: randomUUID(), dispatch_card_id: "d_active_2" }
  });
  assert.equal(in2.status, 201);
  event2 = in2.body.data.event;

  // u_tech sees only own event; u_supervisor sees only d_active_1; u_admin sees both + chain
  const hTech = await api("GET", "/attendance/events", { user: "u_tech" });
  assert.equal(hTech.status, 200);
  assert.deepEqual(hTech.body.data.events.map((e) => e.id), [event1.id]);
  assert.equal("chain" in hTech.body.data, false);

  const hSup = await api("GET", "/attendance/events", { user: "u_supervisor" });
  assert.equal(hSup.status, 200);
  assert.deepEqual(hSup.body.data.events.map((e) => e.id), [event1.id]);

  const hAdmin = await api("GET", "/attendance/events", { user: "u_admin" });
  assert.equal(hAdmin.status, 200);
  assert.equal(hAdmin.body.data.events.length, 2);
  assert.equal(hAdmin.body.data.chain.ok, true);
  assert.equal(JSON.stringify(hAdmin.body).match(/ORAC-B1|pin_hash|482915|730184/), null);

  // Supervisor review on unassigned event2 refused; assigned event1 succeeds without mutating chain
  const revDenied = await api("POST", `/attendance/events/${event2.id}/review`, {
    user: "u_supervisor", body: { status: "acknowledged", note: "Trying another supervisor dispatch" }
  });
  assert.equal(revDenied.status, 403);

  const revOk = await api("POST", `/attendance/events/${event1.id}/review`, {
    user: "u_supervisor", body: { status: "acknowledged", note: "Confirmed arrival at Mimosa crusher." }
  });
  assert.equal(revOk.status, 201);
  assert.equal(verifyChain(disk()).ok, true);

  // Timesheet evidence bridge: supplies clock window, refuses auto-conversion, enforces worker confirmation & Supervisor approval
  const evForbidden = await api("GET", "/attendance/timesheet-evidence?dispatch_card_id=d_active_1&technician_id=u_tech2", { user: "u_tech" });
  assert.equal(evForbidden.status, 403);

  const evOk = await api("GET", `/attendance/timesheet-evidence?dispatch_card_id=d_active_1&work_date=${event1.site_date}`, { user: "u_tech" });
  assert.equal(evOk.status, 200);
  assert.equal(evOk.body.data.auto_convert_hours, false);
  assert.equal(evOk.body.data.worker_confirmation_required, true);
  assert.equal(evOk.body.data.approval_required, true);
  assert.deepEqual(evOk.body.data.sessions[0].event_ids, [event1.id]);

  // Linking another technician's attendance event to u_tech's Timesheet fails 400
  const wrongEvLink = await api("POST", "/dispatch_cards/d_active_1/worksheets", {
    user: "u_tech",
    body: {
      work_date: event1.site_date,
      activity: "Pump check",
      hours_breakdown: { normal: 8, ot_15: 0, ot_20: 0 },
      attendance_evidence_ids: [event2.id],
      client_request_id: `ts-${randomUUID()}`
    }
  });
  assert.equal(wrongEvLink.status, 400);

  const wrongDay = await api("POST", "/dispatch_cards/d_active_1/worksheets", {
    user: "u_tech",
    body: {
      work_date: "2026-01-02",
      activity: "Pump check",
      hours_breakdown: { normal: 8, ot_15: 0, ot_20: 0 },
      attendance_evidence_ids: [event1.id],
      client_request_id: `ts-${randomUUID()}`
    }
  });
  assert.equal(wrongDay.status, 400);
  assert.match(wrongDay.body.message, /work date/);

  // Submitting without worker declaration still fails 400 even with attendance evidence linked
  const noSignoffSubmit = await api("POST", "/dispatch_cards/d_active_1/worksheets", {
    user: "u_tech",
    body: {
      work_date: event1.site_date,
      activity: "Pump check",
      hours_breakdown: { normal: 8, ot_15: 0, ot_20: 0 },
      attendance_evidence_ids: [event1.id],
      submit: true,
      client_request_id: `ts-${randomUUID()}`
    }
  });
  assert.equal(noSignoffSubmit.status, 400);
  assert.equal(noSignoffSubmit.body.code, "SIGNOFF_INCOMPLETE");

  // Valid create with worker attestation links evidence_ids cleanly (even while shift is still open, without invalid solo start_time), leaving Supervisor approval independent
  const wsOk = await api("POST", "/dispatch_cards/d_active_1/worksheets", {
    user: "u_tech",
    body: {
      work_date: event1.site_date,
      activity: "Pump check",
      hours_breakdown: { normal: 8, ot_15: 0, ot_20: 0 },
      signatures: { employee: { name: "Tech One", date: event1.site_date, method: "on_device", attest: true } },
      submit: true,
      attendance_evidence_ids: [event1.id],
      client_request_id: `ts-${randomUUID()}`
    }
  });
  assert.equal(wsOk.status, 200);
  assert.deepEqual(wsOk.body.data.attendance_evidence_ids, [event1.id]);
  assert.equal(wsOk.body.data.status, "Submitted");

  // Clock-out pairs session and keeps chain valid; open/closed evidence never invents hours
  const out1 = await api("POST", "/attendance/clock-out", {
    user: "u_tech", body: { badge_token: badge1, pin: PINS.t1, client_event_id: randomUUID(), dispatch_card_id: "d_active_1" }
  });
  assert.equal(out1.status, 201);
  const evAfterOut = await api("GET", `/attendance/timesheet-evidence?dispatch_card_id=d_active_1&work_date=${event1.site_date}`, { user: "u_tech" });
  assert.equal(evAfterOut.status, 200);
  assert.equal(evAfterOut.body.data.sessions[0].status, "closed");
  assert.deepEqual(evAfterOut.body.data.sessions[0].event_ids, [event1.id, out1.body.data.event.id]);
  assert.equal(verifyChain(disk()).ok, true);
});
