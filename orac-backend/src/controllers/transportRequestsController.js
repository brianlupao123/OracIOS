import { passengerChecks } from "../services/passengerChecks.js";
import { staffCardDay } from "../staffCardAssets.js";
import { randomUUID } from "node:crypto";
import { APPROVED_EMPLOYEE_ROLES, roles } from "../permissions.js";
import { actorFor } from "./internalWorkRequestsController.js";
import { approveTransportRequest, confirmTransportBooking, prepareTransportRequest } from "../services/transportRequestRules.js";

function policyForOffice() {
  try {
    const offices = JSON.parse(process.env.ORAC_TRANSPORT_OFFICES || "[]");
    return Array.isArray(offices) ? offices : [];
  } catch {
    return [];
  }
}

const activeStaff = actor => actor?.is_active === true && APPROVED_EMPLOYEE_ROLES.includes(actor.role);
const records = db => db.transport_requests || [];
const error = (res, status, message) => res.status(status).json({ success: false, error: message });

function transportNotice(db, userId, type, title, message, now = new Date()) {
  db.notifications ??= [];
  db.notifications.push({
    id: randomUUID(), type, user_id: userId, title, message,
    severity: "info", created_at: now.toISOString(), read_by: []
  });
}

function managementApprovers(db, requesterId, departmentApproverId) {
  return (db.users || []).filter(user =>
    activeStaff(user) && user.role === roles.MANAGEMENT &&
    user.id !== requesterId && user.id !== departmentApproverId
  );
}

function visible(actor, row, offices) {
  return row.requesterId === actor.id ||
    (row.status === "Awaiting department approval" && offices.some(office => office.id === row.officeId && office.approverId === actor.id)) ||
    (row.status === "Awaiting Management approval" && actor.role === roles.MANAGEMENT) ||
    (["Approved", "Booking confirmed", "Departed", "Returned"].includes(row.status) && actor.role === roles.FLEET);
}

export function getTransportOptions(req, res) {
  const actor = actorFor(req);
  if (!activeStaff(actor)) return error(res, 403, "Staff access is required.");
  const offices = policyForOffice();
  const own = offices.filter(office => Array.isArray(office.requesterIds) && office.requesterIds.includes(actor.id));
  const charges = new Set(own.flatMap(office => Array.isArray(office.chargeOfficeIds) ? office.chargeOfficeIds : []));
  return res.json({ success: true, data: {
    offices: own.map(({ id, label, chargeOfficeIds }) => ({ id, label, chargeOfficeIds: Array.isArray(chargeOfficeIds) ? chargeOfficeIds : [] })),
    chargeOffices: offices.filter(office => charges.has(office.id)).map(({ id, label }) => ({ id, label }))
  } });
}

export function listTransportRequests(req, res) {
  const actor = actorFor(req);
  if (!activeStaff(actor)) return error(res, 403, "Staff access is required.");
  const offices = policyForOffice();
  return res.json({ success: true, data: records(req.db).filter(row => visible(actor, row, offices)).map(row => ({
    ...Object.fromEntries(Object.entries(row).filter(([key]) => key !== "passengerChecks" || actor.role === roles.FLEET)),
    canDepart: actor.role === roles.FLEET && row.status === "Booking confirmed" && Date.parse(row.pickupAt) <= Date.now(),
    canReturn: actor.role === roles.FLEET && row.status === "Departed" && Boolean(row.tripId),
    canBook: actor.role === roles.FLEET && row.status === "Approved",
    canApprove: row.requesterId !== actor.id && (
      (row.status === "Awaiting department approval" && offices.some(office => office.id === row.officeId && office.approverId === actor.id)) ||
      (row.status === "Awaiting Management approval" && actor.role === roles.MANAGEMENT && row.approvedBy !== actor.id)
    )
  })) });
}

export function createTransportRequest(req, res) {
  const actor = actorFor(req);
  if (!activeStaff(actor)) return error(res, 403, "Staff access is required.");
  const offices = policyForOffice();
  const input = req.body || {};
  const office = offices.find(item => item.id === input.officeId && Array.isArray(item.requesterIds) && item.requesterIds.includes(actor.id));
  const chargeOffice = offices.find(item => item.id === input.chargeOfficeId && Array.isArray(office?.chargeOfficeIds) && office.chargeOfficeIds.includes(item.id));
  if (!office || !chargeOffice) return error(res, 403, "Your account has no approval route for those departments.");
  const approver = (req.db.users || []).find(user => user.id === office.approverId);
  if (!activeStaff(approver)) return error(res, 409, "The designated department approver is unavailable.");
  if (office.needsManagement && !managementApprovers(req.db, actor.id, approver.id).length) {
    return error(res, 409, "An independent Management approver is unavailable. Ask Admin to check the approval route.");
  }
  const now = new Date();
  let trip;
  try {
    trip = prepareTransportRequest({ input, actor, office, chargeOffice, policy: office, now });
  } catch (err) {
    return error(res, 400, err.message);
  }
  const row = { ...trip, id: randomUUID(), createdAt: now.toISOString() };
  req.db.transport_requests ??= [];
  req.db.transport_requests.push(row);
  req.store.audit(req.db, actor, "transport_request", row.id, "TRANSPORT_REQUEST_SUBMITTED", null, { status: row.status });
  transportNotice(req.db, approver.id, "transport_approval_needed", "Transport request to review",
    "Open Internal Requests, then Staff transport, to review the request.", now);
  return res.status(201).json({ success: true, data: row });
}

export function approveTransport(req, res) {
  const actor = actorFor(req);
  if (!activeStaff(actor)) return error(res, 403, "Staff access is required.");
  const offices = policyForOffice();
  const list = records(req.db);
  const index = list.findIndex(row => row.id === req.params.id && visible(actor, row, offices));
  if (index < 0) return error(res, 404, "Transport request unavailable.");
  const row = list[index];
  let next;
  try {
    next = approveTransportRequest({ request: row, actor, currentApproverId: offices.find(office => office.id === row.officeId)?.approverId });
  } catch (err) {
    return error(res, 403, err.message);
  }
  const managers = next.status === "Awaiting Management approval"
    ? managementApprovers(req.db, row.requesterId, actor.id)
    : [];
  if (next.status === "Awaiting Management approval" && !managers.length) {
    return error(res, 409, "An independent Management approver is unavailable. Ask Admin to check the approval route.");
  }
  list[index] = next;
  req.store.audit(req.db, actor, "transport_request", row.id, "TRANSPORT_REQUEST_APPROVAL_RECORDED", { status: row.status }, { status: next.status });
  for (const manager of managers) {
    transportNotice(req.db, manager.id, "transport_management_approval_needed", "Transport request needs Management approval",
      "Open Internal Requests, then Staff transport, to review the department-approved request.");
  }
  if (next.status === "Approved") {
    transportNotice(req.db, row.requesterId, "transport_approved", "Transport approved",
      "Fleet will confirm the booking separately.");
    for (const user of req.db.users || []) {
      if (activeStaff(user) && user.role === roles.FLEET) {
        transportNotice(req.db, user.id, "transport_booking_needed", "Approved transport ready to book",
          "Open Internal Requests, then Staff transport, to assign a vehicle and driver.");
      }
    }
  }
  return res.json({ success: true, data: next });
}

export function getTransportBookingOptions(req, res) {
  const actor = actorFor(req);
  if (!activeStaff(actor) || actor.role !== roles.FLEET) return error(res, 403, "Fleet access is required.");
  return res.json({ success: true, data: {
    vehicles: (req.db.vehicles || []).filter(vehicle => vehicle.status === "AVAILABLE")
      .map(vehicle => ({ id: vehicle.id, label: vehicle.plate_number || vehicle.registration_number || vehicle.id })),
    drivers: (req.db.users || []).filter(activeStaff).map(user => ({ id: user.id, label: user.name || user.full_name || user.id }))
  } });
}

export function bookTransport(req, res) {
  const actor = actorFor(req);
  if (!activeStaff(actor) || actor.role !== roles.FLEET) return error(res, 403, "Fleet access is required.");
  const list = records(req.db);
  const index = list.findIndex(row => row.id === req.params.id && row.status === "Approved");
  if (index < 0) return error(res, 404, "Approved transport request unavailable.");
  const row = list[index];
  const vehicle = (req.db.vehicles || []).find(item => item.id === req.body?.vehicleId);
  const driver = (req.db.users || []).find(user => user.id === req.body?.driverId);
  const endDay = (row.returnTrip?.pickupAt || row.pickupAt).slice(0, 10);
  const day = row.pickupAt.slice(0, 10);
  if (Date.parse(row.pickupAt) <= Date.now()) return error(res, 409, "The pickup time has passed.");
  const checks = passengerChecks(row,vehicle,req.body,staffCardDay());
  if (!vehicle || vehicle.status !== "AVAILABLE" || !activeStaff(driver) || !checks) {
    return error(res, 409, "Confirm available seats, driver authorisation, passenger cover, fitness, insurance and licence through the return date.");
  }
  const allocationConflict = list.some(item => item.status === "Booking confirmed" &&
    (item.vehicleId === vehicle.id || item.driverId === driver.id) &&
    item.pickupAt.slice(0, 10) <= endDay && (item.returnTrip?.pickupAt || item.pickupAt).slice(0, 10) >= day);
  if (allocationConflict) return error(res, 409, "The vehicle or driver is already booked on a trip date.");
  const now = new Date().toISOString();
  const next = {
    ...confirmTransportBooking({ request: row, actor, booking: { id: randomUUID(), requestId: row.id, vehicleId: vehicle.id, driverId: driver.id, ready: true } }),
    vehicleId: vehicle.id,
    driverId: driver.id,
    vehicleLabel: vehicle.plate_number || vehicle.registration_number || vehicle.id,
    driverLabel: driver.name || driver.full_name || driver.id,
    passengerChecks: checks, complianceCheckedAt: now
  };
  list[index] = next;
  req.store.audit(req.db, actor, "transport_request", row.id, "TRANSPORT_BOOKING_CONFIRMED",
    { status: row.status }, { status: next.status, bookingId: next.bookingId, checkedThrough:endDay, seats:checks.passengerSeats });
  transportNotice(req.db, row.requesterId, "transport_booked", "Transport booking confirmed",
    "Fleet assigned a vehicle and driver. Open Staff transport for the details.", new Date(now));
  return res.json({ success: true, data: next });
}
