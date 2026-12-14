// Mine-site kiosk over HTTP: the real persistence middleware, the real JSON store on disk, the real attendance
// routes and the same clock-event subscription router.js registers. Only authMiddleware is replaced by a stub that
// trusts an x-test-user header. Proves what is (and is not) saved. Fictional data only.
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "../src/store.js";
import { persistenceMiddleware } from "../src/persistenceMiddleware.js";
import attendanceRoutes from "../src/attendance/routes.js";
import { onClockEvent } from "../src/attendance/clockEventHooks.js";
import { kioskTimesheetClockHook } from "../src/kioskTimesheetDraft.js";
import { createPinCredential } from "../src/attendance/pin.js";
import { snapshotStaffCard, staffCardAssetsForWrite } from "../src/staffCardAssets.js";

const PIN = "482915";
let server, base, dir, file, unsubscribe, cardCode;
const disk = () => JSON.parse(readFileSync(file, "utf8"));
async function api(path, user, body) {
  const res = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", "x-test-user": user }, body: JSON.stringify(body) });
  return { status: res.status, headers: res.headers, body: await res.json() };
}

test.before(async () => {
  process.env.ORAC_ATTENDANCE_ENABLED = "enabled";
  dir = mkdtempSync(join(tmpdir(), "mine-kiosk-"));
  file = join(dir, "db.json");
  const world = {
    users: [
      { id: "u_tech", name: "Fictional Tech One", role: "Technician", trade: "Fitter", worker_ref: "260001", is_active: true },
      { id: "u_supervisor", name: "Fictional Supervisor", role: "Supervisor", worker_ref: "260002", is_active: true }
    ],
    dispatch_cards: [{ id: "job_mine", dispatch_number: "FX-JOB-9001", status: "active", mine_site: "FICTIONAL MINE A",
      assigned_technician_ids: ["u_tech"], assigned_supervisor_id: "u_supervisor" }],
    mine_site_inductions: [{ technician_id: "u_tech", mine_site: "FICTIONAL MINE A", medical_fit_to_work_pass: true, expiry_date: "2099-01-01" }],
    attendance_pin_credentials: [await createPinCredential("u_tech", PIN, "x", "u_tech")],
    attendance_events: [], field_worksheets: [], audit_logs: [], invoices: []
  };
  const card = staffCardAssetsForWrite(world, "u_tech");
  card.attendance_enabled = true;
  snapshotStaffCard(world, "u_tech", Date.now());
  cardCode = card.issued.code;
  writeFileSync(file, JSON.stringify(world));
  const store = createStore(file);
  unsubscribe = onClockEvent(kioskTimesheetClockHook);
  const app = express();
  app.use(express.json());
  app.use(persistenceMiddleware(store));
  app.use((req, res, next) => {
    const user = req.db.users.find((u) => u.id === req.headers["x-test-user"] && u.is_active);
    if (!user) return res.status(401).json({ success: false });
    req.user = { id: user.id, role: user.role, is_active: true };
    next();
  });
  app.use(attendanceRoutes);
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ success: false, message: err.message }));
  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { unsubscribe(); await new Promise((r) => server.close(r)); rmSync(dir, { recursive: true, force: true }); delete process.env.ORAC_ATTENDANCE_ENABLED; });

test("check worker -> wrong PIN -> typed clock-in -> retry -> card clock-out: one draft on disk, completed after reload", async () => {
  const pristine = readFileSync(file, "utf8");
  const identify = await api("/attendance/kiosk/identify", "u_supervisor", { staff_id: "260001", dispatch_card_id: "job_mine" });
  assert.deepEqual([identify.status, identify.body.data.technician.name, identify.body.data.induction.status], [200, "Fictional Tech One", "PASSED"]);
  assert.equal(readFileSync(file, "utf8"), pristine, "the check-worker call never writes the store");

  const wrong = await api("/attendance/clock-in", "u_supervisor", { staff_id: "260001", pin: "000001", dispatch_card_id: "job_mine", client_event_id: randomUUID() });
  assert.deepEqual([wrong.status, disk().attendance_pin_credentials[0].failed_attempts, disk().field_worksheets.length], [403, 1, 0],
    "the failed attempt is saved even though the answer is an error; no draft");

  const clientEventId = randomUUID();
  const inn = await api("/attendance/clock-in", "u_supervisor", { staff_id: "260001", pin: PIN, dispatch_card_id: "job_mine", client_event_id: clientEventId });
  assert.equal(inn.status, 201);
  const saved = disk();
  assert.equal(saved.field_worksheets.length, 1);
  assert.deepEqual([saved.field_worksheets[0].id, saved.field_worksheets[0].status, saved.field_worksheets[0].attendance_evidence_ids],
    [inn.body.data.timesheet_draft.id, "Draft", [saved.attendance_events[0].id]]);
  assert.equal(saved.attendance_pin_credentials[0].failed_attempts, 0, "a good PIN clears the counter");

  const retry = await api("/attendance/clock-in", "u_supervisor", { staff_id: "260001", pin: PIN, dispatch_card_id: "job_mine", client_event_id: clientEventId });
  assert.deepEqual([retry.status, retry.headers.get("idempotency-replayed") !== null || retry.body.data.replayed, retry.body.data.timesheet_draft.id],
    [200, true, inn.body.data.timesheet_draft.id]);
  assert.equal(disk().field_worksheets.length, 1);

  const out = await api("/attendance/clock-out", "u_supervisor", { badge_token: cardCode, pin: PIN, dispatch_card_id: "job_mine", client_event_id: randomUUID() });
  assert.equal(out.status, 201);
  const after = disk();
  assert.equal(after.field_worksheets.length, 1);
  assert.equal(after.field_worksheets[0].id, inn.body.data.timesheet_draft.id, "the clock-out found the same draft after the store was reloaded from disk");
  assert.equal(after.field_worksheets[0].attendance_window.sessions[0].clock_out_event_id, after.attendance_events.at(-1).id);
  assert.deepEqual(after.field_worksheets[0].hours_breakdown, { normal: 0, ot_15: 0, ot_20: 0 });
});
