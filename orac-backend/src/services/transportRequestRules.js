import { APPROVED_EMPLOYEE_ROLES, hasPermission, roles } from "../permissions.js";

const oneDay = 24 * 60 * 60 * 1000;
const requiredText = (value, label, max = 160) => {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new Error("Enter " + label + ".");
  }
  return value.trim();
};

function tripTime(value, label) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?\+02:00$/.test(value)) {
    throw new Error("Enter " + label + " in Zimbabwe local time.");
  }
  const time = Date.parse(value);
  const expected = value.slice(0, 16);
  if (!Number.isFinite(time) || new Date(time + 2 * 60 * 60 * 1000).toISOString().slice(0, 16) !== expected) {
    throw new Error("Enter a valid " + label + ".");
  }
  return time;
}

// office, policy and actors come from the authenticated server context.
export function prepareTransportRequest({ input, actor, office, chargeOffice, policy, now }) {
  if (!actor?.is_active || !APPROVED_EMPLOYEE_ROLES.includes(actor.role) || !actor.id) {
    throw new Error("An active staff account is required.");
  }
  if (!office?.id || !office.approverId || office.approverId === actor.id || !chargeOffice?.id) {
    throw new Error("Assign an independent department or job approver and a charge department.");
  }
  if (typeof policy?.needsManagement !== "boolean") {
    throw new Error("Configure whether this trip needs Management approval.");
  }

  const pickupAt = tripTime(input.pickupAt, "pickup date and time");
  if (!(now instanceof Date) || !Number.isFinite(now.getTime()) || pickupAt - now.getTime() < oneDay) {
    throw new Error("Request transport at least 24 hours before pickup.");
  }
  if (!Number.isSafeInteger(input.passengerCount) || input.passengerCount < 1) {
    throw new Error("Enter the number of passengers.");
  }

  let returnTrip = null;
  if (input.returnTrip != null) {
    const returnAt = tripTime(input.returnTrip.pickupAt, "return pickup date and time");
    if (returnAt <= pickupAt) throw new Error("The return pickup must be after departure.");
    returnTrip = {
      pickupAt: input.returnTrip.pickupAt,
      pickupPoint: requiredText(input.returnTrip.pickupPoint, "the return pickup point"),
      dropOff: requiredText(input.returnTrip.dropOff, "the return drop-off point")
    };
  }

  return {
    requesterId: actor.id,
    officeId: office.id,
    chargeOfficeId: chargeOffice.id,
    purpose: requiredText(input.purpose, "the trip purpose", 500),
    pickupAt: input.pickupAt,
    pickupPoint: requiredText(input.pickupPoint, "the pickup point"),
    dropOff: requiredText(input.dropOff, "the drop-off point"),
    passengerCount: input.passengerCount,
    returnTrip,
    needsManagement: policy.needsManagement,
    status: "Awaiting department approval"
  };
}

export function approveTransportRequest({ request, actor, currentApproverId }) {
  if (!actor?.is_active || !actor.id || actor.id === request.requesterId) {
    throw new Error("An independent approver is required.");
  }
  if (request.status === "Awaiting department approval" && actor.id === currentApproverId) {
    return {
      ...request,
      approvedBy: actor.id,
      status: request.needsManagement ? "Awaiting Management approval" : "Approved"
    };
  }
  if (request.status === "Awaiting Management approval" && actor.role === roles.MANAGEMENT && actor.id !== request.approvedBy) {
    return { ...request, managementApprovedBy: actor.id, status: "Approved" };
  }
  throw new Error("This approval is unavailable to you.");
}

// booking must be an existing server-verified Fleet allocation for this request.
export function confirmTransportBooking({ request, actor, booking }) {
  if (request.status !== "Approved" || !actor?.is_active || !actor.id || actor.role !== roles.FLEET ||
      !hasPermission(actor, "manageFleetCompliance") || !request.id || !booking?.id ||
      booking.requestId !== request.id || !booking.vehicleId || !booking.driverId || booking.ready !== true) {
    throw new Error("An approved request and a verified Fleet booking are required.");
  }
  return { ...request, bookingId: booking.id, bookedBy: actor.id, status: "Booking confirmed" };
}
