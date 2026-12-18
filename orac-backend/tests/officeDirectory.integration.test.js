// Integration: office routing through the existing My Requests / Team Inbox handlers, a valid successor,
// forbidden cross-office access, HR scoping, and a reversible fictional import of 13 placeholder offices.
// Fictional data only; handlers are called directly with a fake store (no network, mail, database or provider).
import test from "node:test";
import assert from "node:assert/strict";
import { permissions } from "../src/permissions.js";
import { INTERNAL_WORK_REQUEST_TYPE_CODES, NEW_TECHNICIAN_REGISTRATION, findRequestType, recipientsFor } from "../src/internalWorkRequestRules.js";
import {
  createInternalWorkRequest, listInternalWorkRequestInbox, listInternalWorkRequestOutbox,
  getInternalWorkRequest, acknowledgeInternalWorkRequest, transitionInternalWorkRequest
} from "../src/controllers/internalWorkRequestsController.js";
import * as dc from "../src/modules/office-directory/controller.js";
import { harareToday, shiftDay } from "../src/modules/office-directory/model.js";
import { readOfficeDirectory } from "../src/modules/office-directory/directoryReader.js";
import { FICTIONAL_OFFICE_ROWS } from "../src/modules/office-directory/fixtures/fictionalOffices.js";
import { call, fictionalUser, makeDb, makeStore } from "../src/modules/office-directory/fixtures/testKit.js";

const TODAY = harareToday();

// Picks a sender/recipient pair the REAL pairing policy allows, rather than assuming one.
function findPairing() {
  for (const type of INTERNAL_WORK_REQUEST_TYPE_CODES) {
    const policy = findRequestType(type);
    if (!policy || policy.related_required || type === NEW_TECHNICIAN_REGISTRATION) continue;
    for (const sender of permissions.createInternalWorkRequest) {
      const recipient = recipientsFor(type, sender).find((r) => permissions.workInternalWorkRequest.includes(r) && permissions.viewInternalWorkRequestInbox.includes(r) && r !== "Admin" && r !== sender);
      if (recipient) return { type, sender, recipient };
    }
  }
  throw new Error("No usable sender/recipient pairing in the policy");
}

function world() {
  const pair = findPairing();
  const store = makeStore();
  const users = {
    admin: fictionalUser("u_admin", "Fictional Admin", "Admin", "260001"),
    requester: fictionalUser("u_req", "Fictional Requester", pair.sender, "260002"),
    pred: fictionalUser("u_pred", "Fictional Predecessor", pair.recipient, "260003"),
    succ: fictionalUser("u_succ", "Fictional Successor", pair.recipient, "260004"),
    other: fictionalUser("u_other", "Fictional Other Office Colleague", pair.recipient, "260005"),
    hr: fictionalUser("u_hr", "Fictional HR Officer", "Human Resources", "260006"),
    tech: fictionalUser("u_tech", "Fictional Technician", "Technician", "260007")
  };
  const db = makeDb(Object.values(users));
  const as = (user, handler, extra = {}) => call(handler, { db, store, user, ...extra });
  const mkOffice = (name) => as(users.admin, dc.postOffice, { body: { name, code: name.replace(/\W+/g, "-").toUpperCase().slice(0, 20) } }).body.data.id;
  const appoint = (officeId, user, startsOn) => as(users.admin, dc.postAppointment, { body: { office_id: officeId, staff_id: user.worker_ref, starts_on: startsOn } });
  const raise = (body = {}) => as(users.requester, createInternalWorkRequest, {
    body: { request_type: pair.type, subject: "FICTIONAL request", description: "Fictional request for rehearsal.", priority: "Normal", recipient_role: pair.recipient, ...body }
  });
  const inboxIds = (user) => as(user, listInternalWorkRequestInbox).body.data.map((r) => r.id);
  return { pair, store, users, db, as, mkOffice, appoint, raise, inboxIds };
}

test("a valid successor inherits current office work; earlier decisions keep their recorded actor", () => {
  const w = world();
  const officeA = w.mkOffice("FICTIONAL Office A");
  const officeB = w.mkOffice("FICTIONAL Office B");
  const predAppt = w.appoint(officeA, w.users.pred, "2024-01-01");
  assert.equal(predAppt.statusCode, 201, JSON.stringify(predAppt.body));
  assert.equal(w.appoint(officeB, w.users.other, "2024-01-01").statusCode, 201);

  const created = w.raise({ office_id: officeA });
  assert.equal(created.statusCode, 201, JSON.stringify(created.body));
  const id = created.body.data.id;
  assert.equal(created.body.data.office_id, officeA);
  assert.equal(created.body.data.office_name, "FICTIONAL Office A");
  assert.ok(w.as(w.users.requester, listInternalWorkRequestOutbox).body.data.some((r) => r.id === id), "still in My Requests");

  // Forbidden cross-office access: same role, different office -> not listed, not readable, not workable.
  assert.ok(!w.inboxIds(w.users.other).includes(id));
  assert.equal(w.as(w.users.other, getInternalWorkRequest, { params: { id } }).statusCode, 404);
  assert.equal(w.as(w.users.other, acknowledgeInternalWorkRequest, { params: { id } }).statusCode, 404);
  assert.equal(w.as(w.users.other, transitionInternalWorkRequest, { params: { id }, body: { action: "reject", note: "no" } }).statusCode, 404);

  assert.ok(w.inboxIds(w.users.pred).includes(id));
  const ack = w.as(w.users.pred, acknowledgeInternalWorkRequest, { params: { id } });
  assert.equal(ack.statusCode, 200, JSON.stringify(ack.body));
  assert.equal(ack.body.data.assigned_to_user_id, w.users.pred.id);

  const succeeded = w.as(w.users.admin, dc.postSuccessor, { params: { id: predAppt.body.data.id }, body: { staff_id: w.users.succ.worker_ref, starts_on: TODAY } });
  assert.equal(succeeded.statusCode, 201, JSON.stringify(succeeded.body));
  assert.equal(succeeded.body.data.predecessor.ends_on, shiftDay(TODAY, -1));

  assert.equal(w.as(w.users.pred, getInternalWorkRequest, { params: { id } }).statusCode, 200, "predecessor can still read what they handled");
  assert.equal(w.as(w.users.pred, transitionInternalWorkRequest, { params: { id }, body: { action: "start" } }).statusCode, 403);

  assert.ok(w.inboxIds(w.users.succ).includes(id));
  const started = w.as(w.users.succ, transitionInternalWorkRequest, { params: { id }, body: { action: "start" } });
  assert.equal(started.statusCode, 200, JSON.stringify(started.body));
  assert.equal(started.body.data.assigned_to_user_id, w.users.succ.id);
  const completed = w.as(w.users.succ, transitionInternalWorkRequest, { params: { id }, body: { action: "complete", note: "Fictional resolution." } });
  assert.equal(completed.statusCode, 200, JSON.stringify(completed.body));
  assert.equal(completed.body.data.resolved_by_user_id, w.users.succ.id);

  const history = w.as(w.users.admin, getInternalWorkRequest, { params: { id } }).body.data.history;
  const by = (name) => history.filter((h) => h.action === name);
  assert.equal(by("submit")[0].actor_user_id, w.users.requester.id);
  assert.equal(by("acknowledge")[0].actor_user_id, w.users.pred.id, "predecessor stays the recorded actor on the acknowledgement");
  assert.equal(by("office_handover")[0].actor_user_id, w.users.succ.id);
  assert.equal(by("complete")[0].actor_user_id, w.users.succ.id);
  assert.ok(w.db.audit_logs.some((a) => a.action === "INTERNAL_WORK_REQUEST_OFFICE_HANDOVER"));
  assert.equal(w.db.internal_work_requests[0].created_by_user_id, w.users.requester.id);
});

test("account permissions stay separate from appointments; routing needs a real appointee", () => {
  const w = world();
  const office = w.mkOffice("FICTIONAL Office A");
  const empty = w.mkOffice("FICTIONAL Office Empty");
  w.appoint(office, w.users.pred, "2024-01-01");
  assert.equal(w.appoint(office, w.users.tech, "2024-01-01").statusCode, 201);
  const id = w.raise({ office_id: office }).body.data.id;
  // A Technician appointed to the office still holds no inbox or read permission: the login role decides.
  assert.equal(w.as(w.users.tech, listInternalWorkRequestInbox).statusCode, 403);
  assert.equal(w.as(w.users.tech, getInternalWorkRequest, { params: { id } }).statusCode, 404, "unreadable request looks like it does not exist");
  // No current appointee for that role -> refused rather than lost.
  assert.equal(w.raise({ office_id: empty }).statusCode, 409);
  w.as(w.users.admin, dc.archiveOffice, { params: { id: empty } });
  assert.equal(w.raise({ office_id: empty }).statusCode, 400);
  assert.equal(w.raise({ office_id: "off_nope" }).statusCode, 400);
  // Only Admin configures the directory.
  assert.equal(w.as(w.users.requester, dc.postOffice, { body: { name: "FICTIONAL Rogue" } }).statusCode, 403);
  assert.equal(w.as(w.users.hr, dc.postAppointment, { body: { office_id: office, staff_id: "260004", starts_on: TODAY } }).statusCode, 403);
});

test("the existing role-scoped flow still works for a request with no office", () => {
  const w = world();
  w.appoint(w.mkOffice("FICTIONAL Office A"), w.users.pred, "2024-01-01");
  const created = w.raise();
  assert.equal(created.statusCode, 201, JSON.stringify(created.body));
  assert.equal(created.body.data.office_id, null);
  const id = created.body.data.id;
  assert.ok(w.inboxIds(w.users.other).includes(id));
  assert.equal(w.as(w.users.other, acknowledgeInternalWorkRequest, { params: { id } }).statusCode, 200);
});

test("open lists exclude personal HR values; HR maintenance is HR/Admin only and never your own record", () => {
  const w = world();
  const office = w.mkOffice("FICTIONAL Office A");
  w.appoint(office, w.users.pred, "2024-01-01");
  const made = w.as(w.users.hr, dc.postEmployment, { body: { staff_id: w.users.pred.worker_ref, starts_on: "2023-06-01", status: "active", employment_type: "permanent", hr_note: "FICTIONAL private HR note" } });
  assert.equal(made.statusCode, 201, JSON.stringify(made.body));
  assert.equal(made.body.data.hr_note, "FICTIONAL private HR note");

  const open = w.as(w.users.requester, dc.getDirectory);
  assert.equal(open.statusCode, 200);
  const text = JSON.stringify(open.body);
  assert.ok(!text.includes("FICTIONAL private HR note") && !text.includes("permanent") && !text.includes("260003"), "no HR value or Staff ID in the open list");
  assert.ok(JSON.stringify(w.as(w.users.admin, dc.getDirectory).body).includes("260003"));
  assert.ok(!JSON.stringify(readOfficeDirectory(w.db)).includes("FICTIONAL private HR note"));
  assert.equal(w.as(w.users.tech, dc.getDirectory).statusCode, 403);

  assert.equal(w.as(w.users.requester, dc.getEmployment).statusCode, 403);
  assert.equal(w.as(w.users.requester, dc.postEmployment, { body: { staff_id: "260003", starts_on: TODAY, status: "active" } }).statusCode, 403);
  assert.equal(w.as(w.users.hr, dc.getEmployment).body.data.length, 1);
  assert.equal(w.as(w.users.hr, dc.postEmployment, { body: { staff_id: w.users.hr.worker_ref, starts_on: TODAY, status: "active" } }).statusCode, 403);

  const ended = w.as(w.users.hr, dc.patchEmployment, { params: { id: made.body.data.id }, body: { status: "ended", ends_on: shiftDay(TODAY, -1) } });
  assert.equal(ended.statusCode, 200, JSON.stringify(ended.body));
  assert.equal(w.raise({ office_id: office }).statusCode, 409, "no current appointee once employment has ended");
});

test("fictional import of 13 placeholder offices: preview writes nothing, commit is retry-safe, rollback is clean", () => {
  const w = world();
  const rows = FICTIONAL_OFFICE_ROWS.map((r) => ({ ...r }));
  assert.equal(rows.length, 13);
  assert.ok(rows.every((r) => /FICTIONAL/.test(r.name) && r.placeholder === true));

  assert.equal(w.as(w.users.requester, dc.previewImport, { body: { rows } }).statusCode, 403);
  const preview = w.as(w.users.admin, dc.previewImport, { body: { rows } });
  assert.equal(preview.statusCode, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.data.summary.create, 13);
  assert.equal(preview.body.data.can_commit, true);
  assert.equal(w.db.offices, undefined, "preview wrote nothing");

  assert.equal(w.as(w.users.admin, dc.commitImport, { body: { rows, token: "stale" } }).statusCode, 409);
  const commit = w.as(w.users.admin, dc.commitImport, { body: { rows, token: preview.body.data.token, source_label: "fictional-fixture" } });
  assert.equal(commit.statusCode, 201, JSON.stringify(commit.body));
  assert.equal(w.db.offices.length, 13);
  assert.ok(w.db.offices.every((o) => o.import_batch_id === commit.body.data.batch.id && o.placeholder === true));

  const retry = w.as(w.users.admin, dc.commitImport, { body: { rows, token: preview.body.data.token } });
  assert.equal(retry.body.data.already_applied, true);
  assert.equal(w.db.offices.length, 13);
  const again = w.as(w.users.admin, dc.previewImport, { body: { rows } });
  assert.equal(again.body.data.summary.duplicate_existing, 13);
  assert.equal(again.body.data.can_commit, false);

  w.db.offices.push({ id: "off_manual", name: "FICTIONAL Manual Office", active: true });
  const rolled = w.as(w.users.admin, dc.rollbackImport, { params: { id: commit.body.data.batch.id } });
  assert.equal(rolled.statusCode, 200, JSON.stringify(rolled.body));
  assert.equal(rolled.body.data.removed, 13);
  assert.deepEqual(w.db.offices.map((o) => o.id), ["off_manual"]);
  const recommit = w.as(w.users.admin, dc.commitImport, { body: { rows, token: preview.body.data.token } });
  assert.equal(recommit.statusCode, 201);
  assert.equal(w.db.offices.length, 14);

  const used = w.db.offices.find((o) => o.code === "FX-OFFICE-01");
  assert.equal(w.appoint(used.id, w.users.pred, "2024-01-01").statusCode, 201);
  assert.equal(w.as(w.users.admin, dc.rollbackImport, { params: { id: recommit.body.data.batch.id } }).statusCode, 409);
  assert.equal(readOfficeDirectory(w.db).offices.length, 14);
});

test("production office mapping ships empty", async () => {
  const { PRODUCTION_OFFICE_MAPPING } = await import("../src/modules/office-directory/productionMapping.js");
  assert.deepEqual(PRODUCTION_OFFICE_MAPPING.offices, []);
  assert.deepEqual(PRODUCTION_OFFICE_MAPPING.appointments, []);
});
