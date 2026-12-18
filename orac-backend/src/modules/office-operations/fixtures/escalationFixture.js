import { roles } from "../../../permissions.js";

// Fictional people and office only. The department approver below is a REHEARSAL placeholder:
// the real approver for any real office is a company decision and is never inferred from this file.
export function buildEscalationFixture(now = new Date()) {
  const day = n => new Date(now.getTime() + n * 86_400_000).toISOString().slice(0, 10);
  return {
    users: [
      { id: "fx-sales", role: roles.SALES, is_active: true, name: "Fictional Requester" },
      { id: "fx-approver", role: roles.OPERATIONS, is_active: true, name: "Fictional Department Approver" },
      { id: "fx-manager", role: roles.MANAGEMENT, is_active: true, name: "Fictional Management Approver" },
      { id: "fx-fleet", role: roles.FLEET, is_active: true, name: "Fictional Fleet Coordinator" },
      { id: "fx-bystander", role: roles.OPERATIONS, is_active: true, name: "Fictional Bystander" }
    ],
    vehicles: [{ id: "fx-van", registration_number: "FX-0001", status: "AVAILABLE", licence_expiry_date: day(5) }],
    // Server-side policy shape consumed by ORAC_TRANSPORT_OFFICES. Local mode sets it in-process;
    // a hosted rehearsal needs the same shape configured on that host by the operator.
    transportPolicy: [{
      id: "fx-office", label: "Fictional Sales office", requesterIds: ["fx-sales"], chargeOfficeIds: ["fx-office"],
      approverId: "fx-approver", needsManagement: true
    }],
    trip: () => ({
      officeId: "fx-office", chargeOfficeId: "fx-office", pickupAt: day(3) + "T09:00+02:00",
      pickupPoint: "Fictional reception", dropOff: "Fictional workshop", purpose: "Rehearsal trip", passengerCount: 1
    })
  };
}
