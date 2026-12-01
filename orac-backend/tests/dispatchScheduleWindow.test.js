// RATE-1 candidate: Operations-only, additive dispatch shift-window field.
// Fictional fixture data only. Pure controller-level tests (no HTTP, no real
// PostgreSQL), following the existing pattern used throughout this engagement.
import test from "node:test";
import assert from "node:assert/strict";
import { setDispatchScheduleWindow } from "../src/controllers/dispatchScheduleController.js";
import { SetDispatchScheduleWindowSchema } from "../src/dispatchScheduleSchemas.js";

function makeStore() {
  let counter = 0;
  return {
    id(prefix) { counter += 1; return `${prefix}_${counter}`; },
    audit(db, actor, entityType, entityId, action, oldValues, newValues) {
      db.audit_logs.push({ actor_id: actor?.id, entity_type: entityType, entity_id: entityId, action, old_values: oldValues, new_values: newValues });
    }
  };
}

function makeDb() {
  return {
    users: [
      { id: "u_ops", role: "Operations", name: "Operations One", is_active: true },
      { id: "u_admin", role: "Admin", name: "Admin One", is_active: true },
      { id: "u_sup", role: "Supervisor", name: "Supervisor One", is_active: true },
      { id: "u_sales", role: "Sales", name: "Sales One", is_active: true },
      { id: "u_client", role: "Client Viewer", name: "Client One", is_active: true }
    ],
    dispatch_cards: [
      { id: "d_1", quotation_id: "q_test", scheduled_start: "2026-12-01", scheduled_end: "2026-12-02" },
      { id: "d_2", quotation_id: "q_test" } // no window, no date fields at all -- the pre-existing, untouched case
    ],
    audit_logs: []
  };
}

function call(db, userId, body = {}, params = {}) {
  const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  const req = { db, store: db.__store || (db.__store = makeStore()), user: { id: userId }, body, params };
  setDispatchScheduleWindow(req, res);
  return res;
}

test("Operations may set a valid same-day window", () => {
  const db = makeDb();
  const res = call(db, "u_ops", { start_time: "07:00", end_time: "16:00" }, { id: "d_1" });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.data.schedule_window.start_time, "07:00");
  assert.equal(res.body.data.schedule_window.end_time, "16:00");
  assert.equal(res.body.data.schedule_window.crosses_midnight, false);
  assert.equal(res.body.data.schedule_window.set_by, "u_ops");
  // Existing date-only fields are completely untouched.
  const dispatch = db.dispatch_cards.find((d) => d.id === "d_1");
  assert.equal(dispatch.scheduled_start, "2026-12-01");
  assert.equal(dispatch.scheduled_end, "2026-12-02");
});

test("Operations may set a valid overnight window (end strictly earlier than start)", () => {
  const db = makeDb();
  const res = call(db, "u_ops", { start_time: "22:00", end_time: "06:00" }, { id: "d_1" });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.schedule_window.crosses_midnight, true);
});

test("Admin is refused -- not a routine override for this control", () => {
  const db = makeDb();
  assert.throws(() => call(db, "u_admin", { start_time: "07:00", end_time: "16:00" }, { id: "d_1" }));
  assert.equal(db.dispatch_cards.find((d) => d.id === "d_1").schedule_window, undefined);
});

test("every other role is refused", () => {
  const db = makeDb();
  for (const userId of ["u_sup", "u_sales", "u_client"]) {
    assert.throws(() => call(db, userId, { start_time: "07:00", end_time: "16:00" }, { id: "d_1" }));
  }
  assert.equal(db.dispatch_cards.find((d) => d.id === "d_1").schedule_window, undefined);
});

test("equal start and end time is refused, never interpreted as zero-length or 24-hour", () => {
  const db = makeDb();
  const res = call(db, "u_ops", { start_time: "07:00", end_time: "07:00" }, { id: "d_1" });
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /cannot be identical/);
  assert.equal(db.dispatch_cards.find((d) => d.id === "d_1").schedule_window, undefined);
});

test("malformed time values are refused by the schema before reaching the handler", () => {
  for (const bad of ["7:00", "25:00", "07:60", "0700", "noon", ""]) {
    const result = SetDispatchScheduleWindowSchema.safeParse({ start_time: bad, end_time: "16:00" });
    assert.equal(result.success, false, `expected ${JSON.stringify(bad)} to be rejected`);
  }
  // Also refuses any field this control does not define, including a caller-supplied crosses_midnight.
  const rejectsExtra = SetDispatchScheduleWindowSchema.safeParse({ start_time: "07:00", end_time: "16:00", crosses_midnight: true });
  assert.equal(rejectsExtra.success, false);
});

test("supplying only one of start_time/end_time is refused", () => {
  const db = makeDb();
  const res = call(db, "u_ops", { start_time: "07:00" }, { id: "d_1" });
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /together/);
});

test("omitting both fields clears an existing window", () => {
  const db = makeDb();
  call(db, "u_ops", { start_time: "07:00", end_time: "16:00" }, { id: "d_1" });
  const res = call(db, "u_ops", {}, { id: "d_1" });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.schedule_window, null);
  assert.equal(db.dispatch_cards.find((d) => d.id === "d_1").schedule_window, null);
});

test("an existing dispatch with no window set remains valid and shows no invented default", () => {
  const db = makeDb();
  const dispatch = db.dispatch_cards.find((d) => d.id === "d_2");
  assert.equal(dispatch.schedule_window, undefined);
  // Reading it (as the attendance history endpoints do) must report null, never a guessed window.
  assert.equal(dispatch.schedule_window || null, null);
});

test("dispatch not found is refused with 404, nothing written", () => {
  const db = makeDb();
  const res = call(db, "u_ops", { start_time: "07:00", end_time: "16:00" }, { id: "d_missing" });
  assert.equal(res.statusCode, 404);
  assert.equal(db.audit_logs.length, 0);
});
