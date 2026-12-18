import assert from "node:assert/strict";
import { test } from "node:test";
import { approveTransport, createTransportRequest, listTransportRequests } from "../src/controllers/transportRequestsController.js";
import { getVisibleNotifications } from "../src/controllers/notificationController.js";
import { roles } from "../src/permissions.js";

test("a staff trip reaches each eligible approver and Fleet in order", (t) => {
  const prior = process.env.ORAC_TRANSPORT_OFFICES;
  process.env.ORAC_TRANSPORT_OFFICES = JSON.stringify([{
    id: "sales", requesterIds: ["sales"], chargeOfficeIds: ["sales"],
    approverId: "hr", needsManagement: true
  }]);
  t.after(() => {
    if (prior === undefined) delete process.env.ORAC_TRANSPORT_OFFICES;
    else process.env.ORAC_TRANSPORT_OFFICES = prior;
  });
  const users = [
    ["sales", roles.SALES, true], ["hr", roles.HR, true],
    ["manager", roles.MANAGEMENT, true], ["inactive", roles.MANAGEMENT, false],
    ["fleet", roles.FLEET, true], ["other", roles.OPERATIONS, true]
  ].map(([id, role, is_active]) => ({ id, role, is_active }));
  const db = { users };
  const request = (handler, id, body, tripId) => {
    const response = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(payload) { return { code: this.statusCode, ...payload }; }
    };
    return handler({ user: { id }, db, body, params: { id: tripId }, store: { audit() {} } }, response);
  };
  const notifications = (id) => getVisibleNotifications(db, users.find(user => user.id === id)).map(notice => notice.type);
  const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const details = {
    officeId: "sales", chargeOfficeId: "sales", pickupAt: day + "T09:00+02:00",
    pickupPoint: "ORAC reception", dropOff: "Fictional workshop", purpose: "Practice trip", passengerCount: 1
  };
  const manager = users.find(user => user.id === "manager");
  manager.is_active = false;
  assert.equal(request(createTransportRequest, "sales", details).code, 409);
  assert.equal(db.transport_requests, undefined);
  manager.is_active = true;

  const created = request(createTransportRequest, "sales", details);
  assert.equal(created.code, 201);
  const tripId = created.data.id;
  assert.deepEqual(notifications("hr"), ["transport_approval_needed"]);
  assert.deepEqual(notifications("manager"), []);
  assert.equal(request(approveTransport, "sales", null, tripId).code, 403);
  assert.equal(request(approveTransport, "other", null, tripId).code, 404);
  assert.equal(request(listTransportRequests, "fleet").data.length, 0);

  manager.is_active = false;
  assert.equal(request(approveTransport, "hr", null, tripId).code, 409);
  assert.equal(db.transport_requests[0].status, "Awaiting department approval");
  manager.is_active = true;
  assert.equal(request(approveTransport, "hr", null, tripId).data.status, "Awaiting Management approval");
  assert.deepEqual(notifications("manager"), ["transport_management_approval_needed"]);
  assert.deepEqual(notifications("inactive"), []);
  assert.equal(request(listTransportRequests, "fleet").data.length, 0);
  assert.equal(request(approveTransport, "manager", null, tripId).data.status, "Approved");
  assert.deepEqual(notifications("sales"), ["transport_approved"]);
  assert.deepEqual(notifications("fleet"), ["transport_booking_needed"]);
  assert.equal(request(listTransportRequests, "fleet").data[0].id, tripId);
  assert.equal(request(approveTransport, "manager", null, tripId).code, 404);
  assert.deepEqual(notifications("fleet"), ["transport_booking_needed"]);
});
