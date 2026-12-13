import { z } from "zod";
import { CreateServiceRequestSchema } from "../../schemas.js";
import { submitServiceRequest } from "../../controllers/serviceRequestsController.js";
import { checkSpecialistConflict, equipmentBusy, nextSurveyNumber } from "../../controllers/surveyController.js";
import { linkedSurvey, resolveOwnedReferences, surveyRequestView } from "../../serviceRequestRules.js";
import { provisionDailyRoom, surveyStartMs } from "../../services/videoMeetingService.js";
import { hasMeetingConflict } from "../internal-meetings/schedule.js";
import { assignedSurveys, canManageBooking, eligibleHost, updateSurveyNotices } from "./assignments.js";

const actorFor = (req) => req.db.users.find((user) => user.id === req.user?.id && user.is_active !== false);
const fail = (res, status, message) => res.status(status).json({ success: false, message });
const slot = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).refine((time) => {
  const ms = surveyStartMs(time);
  return Number.isFinite(ms) && new Date(ms + 120 * 60_000).toISOString().slice(0, 16) === time;
}, "Enter a valid date and time in Zimbabwe time.");
const requestSchema = CreateServiceRequestSchema.omit({ requested_date: true }).extend({
  mine_site_id: z.string().trim().min(1),
  equipment_tag_id: z.string().trim().min(1),
  scheduled_at: slot,
  request_id: z.string().uuid()
}).strict();
const changeSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("schedule"), revision: z.number().int().nonnegative(),
    host_specialist_id: z.string().min(1), scheduled_at: slot
  }),
  z.strictObject({ action: z.literal("cancel"), revision: z.number().int().positive() })
]);

export function requestSurvey(req, res) {
  const parsed = requestSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, "Check the survey details, site, equipment and preferred time.");
  const { scheduled_at, request_id, ...body } = parsed.data;
  req.body = { ...body, requested_date: scheduled_at.slice(0, 10) };
  return submitServiceRequest(req, res, {
    key: request_id, start: new Date(surveyStartMs(scheduled_at)).toISOString()
  });
}

export function mySurveyAssignments(req, res) {
  const actor = actorFor(req);
  if (!actor || !["Operations", "Supervisor", "Sales"].includes(actor.role)) {
    return fail(res, 403, "Survey assignments are unavailable for this account.");
  }
  res.setHeader?.("Cache-Control", "no-store");
  return res.json({ success: true, data: assignedSurveys(req.db, actor) });
}

function intakeRequest(req, actor) {
  const record = (req.db.service_requests || []).find((row) => row.id === req.params.id);
  return record?.survey_requested_at && canManageBooking(req.db, actor, record) ? record : null;
}

export function surveySpecialists(req, res) {
  const record = intakeRequest(req, actorFor(req));
  if (!record) return fail(res, 404, "Survey request unavailable.");
  const data = req.db.users.filter((user) => eligibleHost(req.db, user, record.client_id))
    .map(({ id, name, role }) => ({ id, name, role }));
  return res.json({ success: true, data });
}

// The client's preferred slot is a request only. The first staff confirmation creates
// a normal virtual survey. All later edits update that same record and keep its notes.
export async function changeAppointment(req, res) {
  const { db, store } = req;
  const actor = actorFor(req);
  const record = intakeRequest(req, actor);
  if (!record) return fail(res, 404, "Survey request unavailable.");
  const parsed = changeSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, "Check the appointment details and try again.");
  if (!["Accepted", "Converted_To_Lead"].includes(record.status)) {
    return fail(res, 409, "Accept this request before scheduling a survey.");
  }
  const current = linkedSurvey(db, record);
  const data = () => surveyRequestView(db, record, true).survey;
  const replay = () => res.json({ success: true, data: data() });
  const stale = () => fail(res, 409, "The appointment changed. Refresh the request before editing.");
  if (record.survey_id && !current) return stale();
  const { revision, action, scheduled_at, host_specialist_id } = parsed.data;
  const cancelling = action === "cancel";
  const start = surveyStartMs(scheduled_at);
  const sameTime = current && surveyStartMs(current.scheduled_at) === start;
  const sameHost = current && current.host_specialist_id === host_specialist_id;
  if (cancelling && current?.status === "CANCELLED") return replay();
  if (current && current.status !== "SCHEDULED") return fail(res, 409, "This appointment is closed.");
  if (!cancelling && sameTime && sameHost) return replay();
  if (revision !== (current?.revision ?? 0)) return stale();

  const timestamp = new Date().toISOString();
  const before = current ? { ...current } : null;
  let change;
  let survey = current;
  if (cancelling) {
    change = "cancelled";
    survey.status = "CANCELLED";
    survey.cancelled_at = timestamp;
  } else {
    const host = db.users.find((user) => user.id === host_specialist_id);
    if (!eligibleHost(db, host, record.client_id)) return fail(res, 400, "Select an available survey specialist.");
    if (start <= Date.now()) return fail(res, 400, "Choose a future survey time.");
    const client = db.clients.find((row) => row.id === record.client_id && row.is_active !== false);
    const refs = resolveOwnedReferences(db, record.client_id, record);
    if (!client || !refs.ok || !refs.mineSite || !refs.equipment) {
      return fail(res, 409, "Check that the client, site and equipment are still active.");
    }
    const duration = 60;
    const surveys = db.virtual_technical_surveys || [];
    if (hasMeetingConflict(db.internal_meetings, host.id, start, start + duration * 60_000)
      || checkSpecialistConflict(surveys, host.id, start, duration, current?.id)
      || equipmentBusy(surveys, client.id, refs.equipment.id, start, duration, current?.id)) {
      return fail(res, 409, "That time is unavailable. Choose another time or specialist.");
    }

    const id = current?.id || store.id("srv");
    const scheduledAt = new Date(start).toISOString();
    let room;
    try {
      // Rotate the private room on every change so the replacement has its own expiry.
      room = await provisionDailyRoom(id, "orac-" + id + "-" + (revision + 1), duration, scheduledAt);
    } catch {
      return fail(res, 503, "Video is unavailable. The appointment has not been changed.");
    }
    if ((linkedSurvey(db, record)?.revision ?? 0) !== revision) return stale();
    change = !current ? "confirmed" : sameTime ? "reassigned" : "rescheduled";
    if (!survey) {
      survey = {
        id, survey_number: nextSurveyNumber(db), service_request_id: record.id,
        client_id: client.id, client_name: client.name, mine_site_id: refs.mineSite.id,
        mine_site: refs.mineSite.name, equipment_tag_id: refs.equipment.id,
        equipment_tag_name: refs.equipment.equipment_name || refs.equipment.tag_code,
        created_at: timestamp, duration_minutes: duration, status: "SCHEDULED"
      };
      (db.virtual_technical_surveys ||= []).push(survey);
      record.survey_id = id;
    }
    Object.assign(survey, {
      host_specialist_id: host.id, host_specialist_name: host.name, scheduled_at: scheduledAt,
      meeting_room_name: room.room_name, meeting_room_url: room.room_url, meeting_is_mock: room.is_mock
    });
    if (!sameTime) {
      survey.confirmed_at = timestamp;
      survey.schedule_revision = revision + 1;
    }
  }
  record.updated_at = survey.updated_at = timestamp;
  survey.revision = revision + 1;
  updateSurveyNotices(req, survey, change);
  const snapshot = (row) => row && ({
    service_request_id: row.service_request_id, scheduled_at: row.scheduled_at,
    host_specialist_id: row.host_specialist_id, status: row.status, revision: row.revision
  });
  store.audit(db, actor, "virtual_technical_survey", survey.id, "SURVEY_" + change.toUpperCase(),
    snapshot(before), snapshot(survey));
  return res.status(before ? 200 : 201).json({ success: true, data: data() });
}
