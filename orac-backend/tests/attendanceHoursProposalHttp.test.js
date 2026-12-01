// RATE-2A: HTTP-level tests for the new dark /attendance/hours-proposal endpoint.
// Real Express app, real persistenceMiddleware, real on-disk JSON store --
// mirrors the existing attendanceHistoryAndScopeHttp.test.js harness exactly.
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "../src/store.js";
import { persistenceMiddleware } from "../src/persistenceMiddleware.js";
import attendanceRoutes from "../src/attendance/routes.js";

let server, base, dir, store, file;

async function api(method, path, { user, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...(user ? { "x-test-user": user } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json() };
}

const disk = () => JSON.parse(readFileSync(file, "utf8"));

test.before(async () => {
  dir = mkdtempSync(join(tmpdir(), "attendance-proposal-"));
  file = join(dir, "db.json");
  store = createStore(file);

  const { db, release } = await store.read();
  db.users.push(
    { id: "u_tech_rp", name: "Proposal Tech", email: "proposal.tech@orac.co.zw", role: "Technician", is_active: true },
    { id: "u_fin_rp", name: "Proposal Finance", email: "proposal.finance@orac.co.zw", role: "Finance", is_active: true }
  );
  db.clients.push({ id: "c_rp", name: "RATE-2A Test Mine", client_type: "permanent", is_active: true });
  db.quotes.push({ id: "q_rp", client_id: "c_rp", status: "PO_Verified", sales_owner_id: "u_sales", currency: "USD" });
  db.dispatch_cards.push(
    { id: "d_rp_windowed", dispatch_number: "JOB-RP1", quotation_id: "q_rp", status: "active", assigned_technician_ids: ["u_tech_rp"], assigned_supervisor_id: "u_supervisor",
      schedule_window: { start_time: "07:00", end_time: "16:00", crosses_midnight: false, set_by: "u_ops", set_at: "2026-12-01T00:00:00.000Z", updated_by: null, updated_at: null } },
    { id: "d_rp_nowindow", dispatch_number: "JOB-RP2", quotation_id: "q_rp", status: "active", assigned_technician_ids: ["u_tech_rp"], assigned_supervisor_id: "u_supervisor" }
  );
  db.attendance_events.push(
    { seq: 1, id: "aev_rp1", technician_id: "u_tech_rp", badge_id: "b1", dispatch_card_id: "d_rp_windowed", event_type: "clock_in", server_time: "2026-12-01T05:00:00.000Z", site_date: "2026-12-01", recorded_by_user_id: "u_tech_rp", capture_channel: "self_phone", client_event_id: "00000000-0000-4000-8000-000000000001", prev_hash: "0".repeat(64), event_hash: "ignored-for-this-test" },
    { seq: 2, id: "aev_rp2", technician_id: "u_tech_rp", badge_id: "b1", dispatch_card_id: "d_rp_windowed", event_type: "clock_out", server_time: "2026-12-01T14:00:00.000Z", site_date: "2026-12-01", recorded_by_user_id: "u_tech_rp", capture_channel: "self_phone", client_event_id: "00000000-0000-4000-8000-000000000002", prev_hash: "ignored-for-this-test", event_hash: "ignored-for-this-test" }
  );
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
  app.use((err, req, res, _next) => res.status(err.status || 500).json({ success: false, message: err.message }));
  await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((r) => server.close(r));
  rmSync(dir, { recursive: true, force: true });
  delete process.env.ORAC_ATTENDANCE_ENABLED;
});

test("flag OFF: a permitted actor gets 409 FEATURE_DISABLED; an unpermitted actor gets 403 -- neither reaches the calculator", async () => {
  delete process.env.ORAC_ATTENDANCE_ENABLED;
  const permitted = await api("GET", "/attendance/hours-proposal?dispatch_card_id=d_rp_windowed&work_date=2026-12-01&technician_id=u_tech_rp", { user: "u_tech_rp" });
  assert.equal(permitted.status, 409);
  assert.equal(permitted.body.code, "FEATURE_DISABLED");
  const unpermitted = await api("GET", "/attendance/hours-proposal?dispatch_card_id=d_rp_windowed&work_date=2026-12-01&technician_id=u_tech_rp", { user: "u_fin_rp" });
  assert.equal(unpermitted.status, 403);
});

test("flag ON, windowed dispatch, clean closed session: returns a proposal with the holiday-unverified exception, and writes nothing", async () => {
  process.env.ORAC_ATTENDANCE_ENABLED = "enabled";
  const before = disk();
  const r = await api("GET", "/attendance/hours-proposal?dispatch_card_id=d_rp_windowed&work_date=2026-12-01&technician_id=u_tech_rp", { user: "u_tech_rp" });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.status, "proposed");
  assert.deepEqual(r.body.data.proposed, { normal: 9, ot_15: 0, ot_20: 0 });
  assert.ok(r.body.data.exceptions.some((e) => e.code === "HOLIDAY_STATUS_UNVERIFIED"));
  assert.equal(r.body.data.proposal_only, true);
  assert.equal(r.body.data.auto_apply, false);
  assert.equal(r.body.data.approval_required, true);
  assert.deepEqual(disk(), before, "a read-only proposal call must change nothing on disk");
});

test("flag ON, dispatch with no Operations-owned schedule window: SCHEDULE_WINDOW_REQUIRED, no proposal, writes nothing", async () => {
  process.env.ORAC_ATTENDANCE_ENABLED = "enabled";
  const before = disk();
  const r = await api("GET", "/attendance/hours-proposal?dispatch_card_id=d_rp_nowindow&work_date=2026-12-01&technician_id=u_tech_rp", { user: "u_tech_rp" });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.status, "review_required");
  assert.equal(r.body.data.proposed, null);
  assert.ok(r.body.data.exceptions.some((e) => e.code === "SCHEDULE_WINDOW_REQUIRED"));
  assert.deepEqual(disk(), before);
});

test("a Technician may read only their own proposal", async () => {
  process.env.ORAC_ATTENDANCE_ENABLED = "enabled";
  const r = await api("GET", "/attendance/hours-proposal?dispatch_card_id=d_rp_windowed&work_date=2026-12-01&technician_id=someone_else", { user: "u_tech_rp" });
  assert.equal(r.status, 403);
});
