import { linkedSurvey } from "../../serviceRequestRules.js";
import { hasPermission } from "../../permissions.js";
import { buildDestination } from "../../notificationDestinations.js";
import { scopeOperationalData } from "../../controllers/coreController.js";

export function inSurveyPortfolio(db, actor, clientId) {
  if (actor.role !== "Sales") return true;
  const client = db.clients?.find((item) => item.id === clientId);
  return Boolean(client && scopeOperationalData([client], "clients", actor, db).length);
}

export function eligibleHost(db, user, clientId) {
  return Boolean(user?.id && user.is_active !== false && user.name?.trim()
    && ["Operations", "Sales", "Supervisor"].includes(user.role)
    && inSurveyPortfolio(db, user, clientId));
}

export function canManageBooking(db, actor, record) {
  return Boolean(actor && actor.is_active !== false && hasPermission(actor, "triageServiceRequests")
    && inSurveyPortfolio(db, actor, record.client_id));
}

export function canReadSurvey(db, actor, survey) {
  if (actor.role === "Client Viewer") return !!actor.client_id && actor.client_id === survey.client_id;
  if (actor.role === "Supervisor" && survey.service_request_id) return actor.id === survey.host_specialist_id;
  return inSurveyPortfolio(db, actor, survey.client_id);
}

// Never expose room credentials, staff notes or internal references through a client list.
export function surveyView(survey, actor) {
  if (actor.role !== "Client Viewer") return survey;
  const { id, survey_number, client_id, client_name, mine_site, equipment_tag_name,
    scheduled_at, duration_minutes, status, meeting_is_mock, service_request_id } = survey;
  return { id, survey_number, client_id, client_name, mine_site, equipment_tag_name,
    scheduled_at, duration_minutes, status, meeting_is_mock, service_request_id };
}

// Project the current assignment from the booking itself, never a second editable task.
// A change of assignee, eligibility or status therefore cannot leave an orphan task.
export function assignedSurveys(db, actor) {
  return (db.service_requests || []).flatMap((request) => {
    const survey = linkedSurvey(db, request);
    if (!survey || survey.status !== "SCHEDULED" || survey.host_specialist_id !== actor.id
      || !eligibleHost(db, actor, survey.client_id)) return [];
    const { id, survey_number, scheduled_at, service_request_id } = survey;
    return [{ id, survey_number, scheduled_at, service_request_id }];
  }).sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at));
}

export function updateSurveyNotices(req, survey, change) {
  const { db, store } = req;
  const record = db.service_requests?.find((row) => row.id === survey.service_request_id);
  if (!record || linkedSurvey(db, record) !== survey) return;
  // Replace obsolete actions. Audit history remains on the service request and survey.
  db.notifications = (db.notifications || []).filter((entry) =>
    entry.entity_id !== survey.id ||
    (entry.type === "survey_reminder" ? change === "reassigned" && !entry.user_id :
      entry.type !== "survey_assignment"
      && (change === "reassigned" || entry.type !== "survey_booking")));
  const add = (notice) => db.notifications.push({
    id: store.id("notif"), entity_type: "virtual_technical_survey", entity_id: survey.id,
    read_by: [], created_at: survey.updated_at, severity: "info", target_roles: [], ...notice
  });
  const destination = buildDestination("service_request", record.id);
  if (survey.status === "SCHEDULED") {
    const host = db.users.find((user) => user.id === survey.host_specialist_id);
    if (eligibleHost(db, host, survey.client_id)) add({
      type: "survey_assignment", title: "Technical survey assigned",
      message: "Open My technical surveys in Internal Requests to review your booking.",
      user_id: host.id, destination: hasPermission(host, "triageServiceRequests") ? destination : null
    });
  }
  addSurveyReminder(req, survey, change, destination);
  if (change !== "reassigned") add({
    type: "survey_booking", title: "Technical survey " + change,
    message: "Open your service requests to view the updated appointment.",
    target_roles: ["Client Viewer"], client_id: record.client_id, destination
  });
}

function addSurveyReminder(req, survey, change, destination) {
  const due = Date.parse(survey.scheduled_at) - 24 * 60 * 60 * 1000;
  if (survey.status !== "SCHEDULED" || !(due > Date.parse(survey.confirmed_at))) return;
  const add = target => req.db.notifications.push({
    id: req.store.id("notif"), entity_id: survey.id, entity_type: "virtual_technical_survey",
    type: "survey_reminder", booking_notice: true, title: "Upcoming technical survey",
    message: "Your survey is within 24 hours. Check your appointment in the portal.",
    read_by: [], target_roles: [], severity: "info", created_at: new Date(due).toISOString(),
    ...target
  });
  if (change !== "reassigned") add({ target_roles: ["Client Viewer"], client_id: survey.client_id, destination });
  if (due > Date.parse(survey.updated_at)) add({ user_id: survey.host_specialist_id });
}
