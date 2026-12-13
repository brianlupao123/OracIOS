// B8: HSE corrective actions. Tracking only -- there is no close/verify
// action here; see ORAC_B7_B8_B9_CLAUDE_RETURN_20261213.md for why.
import assert from "node:assert/strict";
import test from "node:test";
import {
  createCorrectiveAction,
  recordCorrectiveActionProgress,
  listCorrectiveActions
} from "../src/controllers/hseController.js";
import { roles } from "../src/permissions.js";

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; }
  };
}

function makeMockDb() {
  return {
    users: [
      { id: "u_admin", role: roles.ADMIN, name: "Alice Admin", is_active: true },
      { id: "u_sup", role: roles.SUPERVISOR, name: "Simon Supervisor", is_active: true },
      { id: "u_hse", role: "HSE & Quality", name: "Helen HSE", is_active: true },
      { id: "u_tech_1", role: roles.TECHNICIAN, name: "Tom Tech", is_active: true },
      { id: "u_tech_2", role: roles.TECHNICIAN, name: "Tina Tech", is_active: true },
      { id: "u_inactive", role: roles.TECHNICIAN, name: "Inactive Tech", is_active: false }
    ],
    hse_incident_reports: [
      { id: "inc-1", incident_number: "INC-000001", severity: "FIRST_AID", status: "OPEN" }
    ],
    hse_corrective_actions: [],
    audit_log: []
  };
}

const mockStore = {
  id: (prefix) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
  audit: (db, actor, entity, entityId, action, before, after) => {
    db.audit_log = db.audit_log || [];
    db.audit_log.push({ at: new Date().toISOString(), actor, entity, entityId, action, before, after });
  }
};

function req(db, userId, body = {}, params = {}) {
  return { db, store: mockStore, user: { id: userId }, body, params };
}

test("B8: Supervisor assigns a corrective action with a responsible person and due date; audited", () => {
  const db = makeMockDb();
  const res = mockRes();
  createCorrectiveAction(req(db, "u_sup", {
    incident_id: "inc-1",
    responsible_person_id: "u_tech_1",
    due_date: "2026-12-20",
    action_required: "Re-guard the conveyor nip point"
  }), res);

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.status, "Open");
  assert.equal(res.body.data.responsible_person_id, "u_tech_1");
  assert.equal(res.body.data.responsible_person_name, "Tom Tech");
  assert.equal(res.body.data.due_date, "2026-12-20");
  assert.deepEqual(res.body.data.evidence, []);
  assert.equal(db.hse_corrective_actions.length, 1);
  assert.equal(db.audit_log.some((e) => e.action === "CORRECTIVE_ACTION_ASSIGNED"), true);
});

test("B8: a Technician cannot assign a corrective action to themselves or anyone else", () => {
  const db = makeMockDb();
  const res = mockRes();
  createCorrectiveAction(req(db, "u_tech_1", {
    incident_id: "inc-1", responsible_person_id: "u_tech_1", due_date: "2026-12-20", action_required: "Self-assign"
  }), res);
  assert.equal(res.statusCode, 403);
  assert.equal(db.hse_corrective_actions.length, 0);
});

test("B8: assignment is rejected for a non-existent incident or an inactive/unknown responsible person", () => {
  const db = makeMockDb();
  let res = mockRes();
  createCorrectiveAction(req(db, "u_sup", {
    incident_id: "no-such-incident", responsible_person_id: "u_tech_1", due_date: "2026-12-20", action_required: "x"
  }), res);
  assert.equal(res.statusCode, 404);

  res = mockRes();
  createCorrectiveAction(req(db, "u_sup", {
    incident_id: "inc-1", responsible_person_id: "u_inactive", due_date: "2026-12-20", action_required: "x"
  }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /active user/);

  res = mockRes();
  createCorrectiveAction(req(db, "u_sup", {
    incident_id: "inc-1", responsible_person_id: "no-such-user", due_date: "2026-12-20", action_required: "x"
  }), res);
  assert.equal(res.statusCode, 400);
});

test("B8: the responsible person can record progress and attach evidence, reaching Completed_Pending_Verification but never Closed", () => {
  const db = makeMockDb();
  createCorrectiveAction(req(db, "u_sup", {
    incident_id: "inc-1", responsible_person_id: "u_tech_1", due_date: "2026-12-20", action_required: "Re-guard the conveyor nip point"
  }), mockRes());
  const actionId = db.hse_corrective_actions[0].id;

  let res = mockRes();
  recordCorrectiveActionProgress(req(db, "u_tech_1", { note: "Guard fabricated, awaiting fit", status: "In_Progress" }, { id: actionId }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.status, "In_Progress");
  assert.equal(res.body.data.evidence.length, 1);

  res = mockRes();
  recordCorrectiveActionProgress(req(db, "u_tech_1", {
    note: "Guard fitted and tested", evidence_reference: "PHOTO-CACT-1", status: "Completed_Pending_Verification"
  }, { id: actionId }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.status, "Completed_Pending_Verification");
  assert.equal(res.body.data.evidence.length, 2);
  assert.equal(res.body.data.evidence[1].evidence_reference, "PHOTO-CACT-1");

  // No closure path exists at all: the schema itself has no "Closed"/"Verified" status.
  res = mockRes();
  recordCorrectiveActionProgress(req(db, "u_tech_1", { note: "Trying to close it myself", status: "Closed" }, { id: actionId }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(db.hse_corrective_actions[0].status, "Completed_Pending_Verification");

  assert.equal(db.audit_log.filter((e) => e.action === "CORRECTIVE_ACTION_PROGRESS_RECORDED").length, 2);
});

test("B8: an unrelated Technician cannot record progress on someone else's corrective action", () => {
  const db = makeMockDb();
  createCorrectiveAction(req(db, "u_sup", {
    incident_id: "inc-1", responsible_person_id: "u_tech_1", due_date: "2026-12-20", action_required: "x"
  }), mockRes());
  const actionId = db.hse_corrective_actions[0].id;

  const res = mockRes();
  recordCorrectiveActionProgress(req(db, "u_tech_2", { note: "Trying to update someone else's action", status: "In_Progress" }, { id: actionId }), res);
  assert.equal(res.statusCode, 403);
  assert.equal(db.hse_corrective_actions[0].status, "Open");
});

test("B8: record access is scoped -- elevated roles see every corrective action, the responsible person sees only their own", () => {
  const db = makeMockDb();
  createCorrectiveAction(req(db, "u_sup", {
    incident_id: "inc-1", responsible_person_id: "u_tech_1", due_date: "2026-12-20", action_required: "x"
  }), mockRes());
  createCorrectiveAction(req(db, "u_sup", {
    incident_id: "inc-1", responsible_person_id: "u_tech_2", due_date: "2026-12-21", action_required: "y"
  }), mockRes());

  let res = mockRes();
  listCorrectiveActions(req(db, "u_hse"), res);
  assert.equal(res.body.data.length, 2);

  res = mockRes();
  listCorrectiveActions(req(db, "u_tech_1"), res);
  assert.equal(res.body.data.length, 1);
  assert.equal(res.body.data[0].responsible_person_id, "u_tech_1");
});
