import { approveTransport, createTransportRequest, listTransportRequests } from "../../controllers/transportRequestsController.js";
import { getVisibleNotifications } from "../../controllers/notificationController.js";
import { updateFleetLicenceReminders } from "../../services/fleetLicenceReminders.js";

// Sales -> designated department approver -> independent Management -> Fleet.
// runEscalationRehearsal() only talks to a "client" so the same assertions run in-process
// (local client below) or against a hosted fictional office (HTTP client in the CLI).
const refused = code => code === 403 || code === 404;

export async function runEscalationRehearsal(client, fixture) {
  const steps = [];
  const check = (name, ok, detail = "") => steps.push({ name, ok: Boolean(ok), detail: ok ? "" : String(detail) });
  const types = async who => (await client.alerts(who)).map(notice => notice.type);
  const transportAlerts = async who => (await types(who)).filter(type => type.startsWith("transport_"));

  const created = await client.call("sales", "create", { body: fixture.trip() });
  check("Sales submits the request", created.code === 201, created.code);
  const id = created.data?.id;
  if (!id) return { passed: false, steps };

  check("designated approver is alerted", (await types("approver")).includes("transport_approval_needed"));
  check("Management is not alerted yet", (await transportAlerts("manager")).length === 0);
  check("Fleet has no alert before approval", (await transportAlerts("fleet")).length === 0);
  check("Fleet list is empty before approval", (await client.call("fleet", "list")).data.length === 0);
  check("requester cannot approve own request", refused((await client.call("sales", "approve", { id })).code));
  check("bystander cannot see or approve", refused((await client.call("bystander", "approve", { id })).code));
  check("Fleet cannot approve", refused((await client.call("fleet", "approve", { id })).code));
  check("Management cannot skip the department step", refused((await client.call("manager", "approve", { id })).code));

  const dept = await client.call("approver", "approve", { id });
  check("department approver advances to Management", dept.data?.status === "Awaiting Management approval", dept.code);
  check("independent Management is alerted", (await types("manager")).includes("transport_management_approval_needed"));
  check("Fleet still sees nothing after department approval",
    (await transportAlerts("fleet")).length === 0 && (await client.call("fleet", "list")).data.length === 0);
  check("department approver cannot give the Management approval", refused((await client.call("approver", "approve", { id })).code));
  check("requester cannot give the Management approval", refused((await client.call("sales", "approve", { id })).code));

  const final = await client.call("manager", "approve", { id });
  check("Management gives the final approval", final.data?.status === "Approved", final.code);
  check("requester is told it is approved", (await types("sales")).includes("transport_approved"));
  check("Fleet is alerted only now", (await types("fleet")).includes("transport_booking_needed"));
  check("Fleet can now list the request", (await client.call("fleet", "list")).data.some(row => row.id === id));
  check("approval cannot be repeated", refused((await client.call("manager", "approve", { id })).code));
  check("bystander has no transport alert", (await transportAlerts("bystander")).length === 0);

  if (client.fleetLicenceReminder) {
    await client.fleetLicenceReminder();
    check("verified Fleet licence reminder still reaches Fleet", (await types("fleet")).includes("fleet_licence_expiry"));
  }
  return { passed: steps.every(step => step.ok), steps };
}

// In-process client: real controllers and notification visibility, fake req/res, no network or store.
export function createLocalClient(fixture, { env = process.env } = {}) {
  const prior = env.ORAC_TRANSPORT_OFFICES;
  env.ORAC_TRANSPORT_OFFICES = JSON.stringify(fixture.transportPolicy);
  const db = { users: structuredClone(fixture.users), vehicles: structuredClone(fixture.vehicles), notifications: [] };
  const ids = { sales: "fx-sales", approver: "fx-approver", manager: "fx-manager", fleet: "fx-fleet", bystander: "fx-bystander" };
  const handlers = { create: createTransportRequest, list: listTransportRequests, approve: approveTransport };
  return {
    db,
    restore() { if (prior === undefined) delete env.ORAC_TRANSPORT_OFFICES; else env.ORAC_TRANSPORT_OFFICES = prior; },
    async call(who, action, { id, body } = {}) {
      const response = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(payload) { return { code: this.statusCode, ...payload }; }
      };
      return handlers[action]({ user: { id: ids[who] }, db, body, params: { id }, store: { audit() {} } }, response);
    },
    async alerts(who) {
      return getVisibleNotifications(db, db.users.find(user => user.id === ids[who]));
    },
    async fleetLicenceReminder() { updateFleetLicenceReminders(db, new Date()); }
  };
}
