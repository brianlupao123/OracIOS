// backend/src/controllers/surveyController.js
//
// Virtual technical survey booking, video access and survey notes.

import {
  BookVirtualSurveySchema,
  ConvertBookingToSurveySchema,
  CompleteSurveyWithNotesSchema
} from "../schemas.js";

import {
  enrichEquipmentTag,
  enrichMineSite,
  findClient,
  findEquipmentTag,
  findMineSite,
  isRecordActive,
  validateEquipmentTagForClient
} from "../services/entityHierarchy.js";
import { scopeOperationalData } from "./coreController.js";
import { canReadSurvey, surveyView, updateSurveyNotices } from "../modules/surveys/assignments.js";
import { hasMeetingConflict } from "../modules/internal-meetings/schedule.js";

import {
  provisionDailyRoom,
  generateMeetingToken,
  meetingEndMs,
  surveyStartMs
} from "../services/videoMeetingService.js";

function resolveActor(req) {
  if (!req.user?.id) return null;
  return (req.db?.users || []).find((user) => user.id === req.user.id) || null;
}

function checkPermission(actor, allowedRoles = ["Admin", "Management", "Operations", "Supervisor", "Sales"]) {
  if (!actor) {
    const err = new Error("Unauthorized. Authentication required.");
    err.statusCode = 401;
    throw err;
  }
  if (actor.is_active === false || !allowedRoles.includes(actor.role)) {
    const err = new Error(`Forbidden: role '${actor?.role}' lacks permission`);
    err.statusCode = 403;
    throw err;
  }
}

function checkSurveyClient(actor, clientId = actor.client_id) {
  if (actor.role === "Client Viewer" && (!actor.client_id || clientId !== actor.client_id)) {
    const err = new Error("Forbidden: Survey access requires matching client ownership.");
    err.statusCode = 403;
    throw err;
  }
}

// Keep the existing display format without deriving references from a clock
// that repeats every 1,000 seconds. Existing invoice and survey IDs stay intact.
export function nextSurveyNumber(db) {
  let highest = 0;
  for (const row of db.virtual_technical_surveys || []) {
    const match = /^VTS-([0-9]{6,})$/.exec(row.survey_number);
    if (match && Number.isSafeInteger(Number(match[1]))) highest = Math.max(highest, Number(match[1]));
  }
  return "VTS-" + String(highest + 1).padStart(6, "0");
}

export function equipmentBusy(surveys, clientId, tagId, start, duration, excludeId) {
  if (!clientId || !tagId || tagId === "TAG-GENERAL") return false;
  const end = start + (duration || 60) * 60_000;
  return (surveys || []).some(row => {
    if (row.id === excludeId || row.status !== "SCHEDULED" ||
        row.client_id !== clientId || row.equipment_tag_id !== tagId) return false;
    const existing = surveyStartMs(row.scheduled_at);
    return existing < end && existing + (row.duration_minutes || 60) * 60_000 > start;
  });
}

export function checkSpecialistConflict(surveys = [], specialistId, startsAtMs, durationMinutes = 60, excludeSurveyId = null) {
  if (!specialistId || !Number.isFinite(startsAtMs)) return null;
  const candidateEnd = startsAtMs + (durationMinutes || 60) * 60_000;
  for (const s of surveys) {
    if (excludeSurveyId && s.id === excludeSurveyId) continue;
    if (s.host_specialist_id !== specialistId) continue;
    if (s.status === "CANCELLED") continue;
    const existingStart = surveyStartMs(s.scheduled_at);
    if (!Number.isFinite(existingStart)) continue;
    const existingEnd = existingStart + (s.duration_minutes || 60) * 60_000;
    if (startsAtMs < existingEnd && candidateEnd > existingStart) {
      return s;
    }
  }
  return null;
}


const BOOKING_ROLES = ["Admin", "Management", "Operations", "Supervisor", "Sales", "Client Viewer"];

function scopedBookingClients(db, actor) {
  return scopeOperationalData(db.clients || [], "clients", actor, db)
    .filter((client) => actor.role !== "Client Viewer" || client.id === actor.client_id);
}

/**
 * Minimum-data lookup for the survey booking form: names and parent links only (no contacts, rates or
 * locations). Scoped like the other client data: a Client Viewer sees only their own client, Sales only
 * clients in their portfolio. Inactive clients, sites and equipment are not offered for a new booking.
 */
export const getSurveyBookingOptions = (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, BOOKING_ROLES);
    const db = req.db;
    const scoped = scopedBookingClients(db, actor).filter(isRecordActive);
    const clientIds = new Set(scoped.map((client) => client.id));
    const sites = (db.mine_sites || [])
      .filter((site) => clientIds.has(site.client_id))
      .map((site) => enrichMineSite(db, site))
      .filter((site) => site.is_active && site.client_is_active);
    const siteIds = new Set(sites.map((site) => site.id));
    const equipment = (db.equipment_tags || [])
      .map((tag) => enrichEquipmentTag(db, tag))
      .map((tag) => ({ tag, site: tag.hierarchy_path.find((node) => node.type === "mine_site") }))
      .filter(({ tag, site }) => tag.is_active && tag.plant_is_active && tag.plant_section_is_active && site && siteIds.has(site.id))
      .map(({ tag, site }) => ({
        id: tag.id,
        site_id: site.id,
        client_id: (db.mine_sites || []).find((candidate) => candidate.id === site.id)?.client_id,
        tag_code: tag.tag_code,
        name: tag.equipment_name,
        area: [tag.plant_name, tag.plant_section_name].filter(Boolean).join(" / ")
      }));
    return res.json({
      success: true,
      data: {
        clients: scoped.map((client) => ({ id: client.id, name: client.name })),
        sites: sites.map((site) => ({ id: site.id, client_id: site.client_id, name: site.name })),
        equipment
      }
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

function checkSurveyRelations(db, actor, val) {
  const derived = {};
  const directory = val.booking_source === "directory" || Boolean(val.mine_site_id);
  const client = findClient(db, val.client_id);
  if (actor.role === "Sales" && !scopedBookingClients(db, actor).some(({ id }) => id === val.client_id)) {
    return { ok: false, status: 403, code: "CLIENT_NOT_ELIGIBLE", message: "Choose a client from your sales portfolio." };
  }
  if (directory && !client) {
    return { ok: false, code: "CLIENT_NOT_ELIGIBLE", message: "Choose an active client." };
  }
  if (client) {
    if (!isRecordActive(client)) {
      return { ok: false, code: "CLIENT_INACTIVE", message: "That client is no longer active. Choose another client." };
    }
    derived.client_name = client.name || val.client_name;
  }
  let site = null;
  if (directory && !val.mine_site_id) {
    return { ok: false, code: "SITE_REQUIRED", message: "Choose a site for the selected client." };
  }
  if (val.mine_site_id) {
    site = findMineSite(db, val.mine_site_id);
    if (!site || site.client_id !== val.client_id) {
      return { ok: false, code: "SITE_CLIENT_MISMATCH", message: "Choose a site that belongs to the selected client." };
    }
    if (!isRecordActive(site)) {
      return { ok: false, code: "SITE_INACTIVE", message: "That site is no longer active. Choose another site." };
    }
    derived.mine_site = site.name || val.mine_site;
  }
  const tag = val.equipment_tag_id ? findEquipmentTag(db, val.equipment_tag_id) : null;
  if (directory && !tag) {
    return { ok: false, code: "EQUIPMENT_NOT_ELIGIBLE", message: "Choose active equipment at the selected site." };
  }
  if (tag) {
    const check = validateEquipmentTagForClient(db, { tagId: tag.id, clientId: val.client_id });
    if (!check.ok) {
      return { ok: false, code: "EQUIPMENT_NOT_ELIGIBLE", message: "Choose equipment that belongs to the selected client and is active." };
    }
    const tagSite = enrichEquipmentTag(db, tag).hierarchy_path.find((node) => node.type === "mine_site");
    if (site && tagSite?.id !== site.id) {
      return { ok: false, code: "EQUIPMENT_SITE_MISMATCH", message: "Choose equipment that is at the selected site." };
    }
    derived.equipment_tag_name = tag.equipment_name || val.equipment_tag_name;
    if (!site && tagSite?.name) derived.mine_site = tagSite.name;
  }
  return { ok: true, derived };
}

export const bookSurvey = async (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, BOOKING_ROLES);

    const parseResult = BookVirtualSurveySchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        message: parseResult.error.issues[0]?.message || "Invalid survey booking data",
        errors: parseResult.error.issues
      });
    }

    const val = parseResult.data;
    checkSurveyClient(actor, val.client_id);
    if (actor.role === "Client Viewer") {
      return res.status(403).json({ success: false, message: "Request a technical survey from your client portal for staff confirmation." });
    }
    const startsAt = surveyStartMs(val.scheduled_at);
    if (!Number.isFinite(startsAt) || startsAt <= Date.now()) {
      return res.status(400).json({ success: false, message: "Enter a future survey date and time." });
    }
    const scheduledAt = new Date(startsAt).toISOString();
    req.db.virtual_technical_surveys = req.db.virtual_technical_surveys || [];

    // Older portal builds send typed names and omit the directory source and site ID.
    const relation = checkSurveyRelations(req.db, actor, val);
    if (!relation.ok) {
      return res.status(relation.status || 400).json({ success: false, code: relation.code, message: relation.message });
    }
    Object.assign(val, relation.derived);

    if (hasMeetingConflict(req.db.internal_meetings, val.host_specialist_id, startsAt, startsAt + (val.duration_minutes || 60) * 60_000)) {
      return res.status(409).json({ success: false, code: "SPECIALIST_SCHEDULE_CONFLICT", message: "The specialist is already booked at that time." });
    }
    if (equipmentBusy(req.db.virtual_technical_surveys, val.client_id, val.equipment_tag_id, startsAt, val.duration_minutes)) {
      return res.status(409).json({ success: false, message: "Equipment already booked for that time." });
    }
    const conflict = checkSpecialistConflict(req.db.virtual_technical_surveys, val.host_specialist_id, startsAt, val.duration_minutes);
    if (conflict) {
      return res.status(409).json({
        success: false,
        code: "SPECIALIST_SCHEDULE_CONFLICT",
        message: "Assigned specialist already has a consultation scheduled during this time.",
        conflicting_survey_id: conflict.id
      });
    }

    const surveyId = req.store.id("srv");


    // Provision Daily.co WebRTC video room
    const room = await provisionDailyRoom(surveyId, `orac-${surveyId}`, val.duration_minutes, scheduledAt);

    const record = {
      id: surveyId,
      survey_number: nextSurveyNumber(req.db),
      client_id: val.client_id,
      client_name: val.client_name,
      equipment_tag_id: val.equipment_tag_id,
      equipment_tag_name: val.equipment_tag_name,
      mine_site: val.mine_site,
      mine_site_id: val.mine_site_id || null,
      scheduled_at: scheduledAt,
      duration_minutes: val.duration_minutes,
      meeting_room_name: room.room_name,
      meeting_room_url: room.room_url,
      meeting_is_mock: room.is_mock,
      status: "SCHEDULED",
      host_specialist_id: val.host_specialist_id,
      host_specialist_name: val.host_specialist_name,
      client_engineer_name: val.client_engineer_name,
      client_engineer_email: val.client_engineer_email || null,
      wear_assessment_notes: null,
      wear_depth_mm: null,
      recommended_lining_spec: null,
      ai_minutes_transcript: null,
      ai_extracted_scope: null,
      linked_quote_id: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    req.db.virtual_technical_surveys.push(record);
    req.store.audit(req.db, actor, "virtual_technical_survey", record.id, "SURVEY_BOOKED", null, record);

    return res.status(201).json({ success: true, data: record });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const convertBookingToSurvey = async (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, ["Admin", "Management", "Operations", "Sales"]);

    const parseResult = ConvertBookingToSurveySchema.safeParse({
      ...req.body,
      booking_id: req.params?.id || req.body?.booking_id
    });
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        message: parseResult.error.issues[0]?.message || "Invalid booking conversion data",
        errors: parseResult.error.issues
      });
    }

    const val = parseResult.data;
    const bookingId = val.booking_id;
    if (!bookingId) {
      return res.status(400).json({ success: false, message: "Booking ID is required." });
    }

    req.db.survey_bookings = req.db.survey_bookings || [];
    req.db.virtual_technical_surveys = req.db.virtual_technical_surveys || [];
    req.db.leads = req.db.leads || [];
    req.db.clients = req.db.clients || [];

    const booking = req.db.survey_bookings.find((b) => b.id === bookingId || b.reference === bookingId);
    if (!booking) {
      return res.status(404).json({ success: false, code: "BOOKING_NOT_FOUND", message: "Booking not found." });
    }

    if (booking.slot_status === "cancelled") {
      return res.status(409).json({ success: false, code: "BOOKING_CANCELLED", message: "Cannot convert a cancelled booking." });
    }

    const client = req.db.clients.find((c) => c.id === val.client_id);
    if (!client) {
      return res.status(404).json({ success: false, code: "CLIENT_NOT_FOUND", message: "Client not found." });
    }

    // Idempotent retry: if booking was already converted, safely return existing consultation
    const existing = req.db.virtual_technical_surveys.find((s) => s.booking_id === booking.id || s.id === booking.survey_id);
    if (existing) {
      return res.status(200).json({
        success: true,
        data: existing,
        already_converted: true,
        message: "Booking was already converted to a consultation."
      });
    }

    const slotStr = `${booking.slot_date}T${booking.slot_time}`;
    const startsAt = surveyStartMs(slotStr);
    if (!Number.isFinite(startsAt)) {
      return res.status(400).json({ success: false, message: "Booking has an invalid slot date or time." });
    }
    const scheduledAt = new Date(startsAt).toISOString();
    const durationMinutes = val.duration_minutes || 60;

    if (hasMeetingConflict(req.db.internal_meetings, val.host_specialist_id, startsAt, startsAt + durationMinutes * 60_000)) {
      return res.status(409).json({ success: false, code: "SPECIALIST_SCHEDULE_CONFLICT", message: "The specialist is already booked at that time." });
    }
    if (equipmentBusy(req.db.virtual_technical_surveys, val.client_id, val.equipment_tag_id, startsAt, durationMinutes)) {
      return res.status(409).json({ success: false, message: "Equipment already booked for that time." });
    }
    const conflict = checkSpecialistConflict(req.db.virtual_technical_surveys, val.host_specialist_id, startsAt, durationMinutes);
    if (conflict) {
      return res.status(409).json({
        success: false,
        code: "SPECIALIST_SCHEDULE_CONFLICT",
        message: "Assigned specialist already has a consultation scheduled during this time.",
        conflicting_survey_id: conflict.id
      });
    }

    const surveyId = req.store.id("srv");

    const room = await provisionDailyRoom(surveyId, `orac-${surveyId}`, durationMinutes, scheduledAt);

    const lead = req.db.leads.find((l) => l.id === booking.lead_id || (l.booking_reference && l.booking_reference === booking.reference));
    const specialistUser = (req.db.users || []).find((u) => u.id === val.host_specialist_id);
    const hostSpecialistName = val.host_specialist_name || specialistUser?.name || "Lead Rubber Lining Specialist";

    const survey = {
      id: surveyId,
      survey_number: nextSurveyNumber(req.db),
      client_id: val.client_id,
      client_name: val.client_name || client.name || client.company_name || booking.company_name || "Client",
      equipment_tag_id: val.equipment_tag_id || "TAG-GENERAL",
      equipment_tag_name: val.equipment_tag_name || booking.survey_type || "Technical Survey Equipment",
      mine_site: val.mine_site || booking.site_location || client.mine_site || "Main Site",
      scheduled_at: scheduledAt,
      duration_minutes: durationMinutes,
      meeting_room_name: room.room_name,
      meeting_room_url: room.room_url,
      meeting_is_mock: room.is_mock,
      status: "SCHEDULED",
      host_specialist_id: val.host_specialist_id,
      host_specialist_name: hostSpecialistName,
      client_engineer_name: val.client_engineer_name || booking.contact_name || "",
      client_engineer_email: val.client_engineer_email || booking.email || null,
      booking_id: booking.id,
      booking_reference: booking.reference,
      lead_id: lead ? lead.id : null,
      source: "public_booking_conversion",
      wear_assessment_notes: null,
      wear_depth_mm: null,
      recommended_lining_spec: null,
      ai_minutes_transcript: null,
      ai_extracted_scope: null,
      linked_quote_id: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    req.db.virtual_technical_surveys.push(survey);

    const prevBookingStatus = booking.slot_status;
    booking.survey_id = survey.id;
    if (booking.slot_status === "requested") {
      booking.slot_status = "confirmed";
    }
    booking.updated_at = new Date().toISOString();

    if (lead) {
      lead.survey_id = survey.id;
      if (lead.status === "New") {
        lead.status = "In Progress";
      }
      lead.updated_at = new Date().toISOString();
    }

    req.store.audit(req.db, actor, "virtual_technical_survey", survey.id, "SURVEY_CONVERTED_FROM_BOOKING", null, {
      booking_id: booking.id,
      lead_id: lead?.id,
      survey_number: survey.survey_number
    });
    req.store.audit(req.db, actor, "survey_booking", booking.id, "SURVEY_SLOT_CONVERTED", { slot_status: prevBookingStatus }, {
      slot_status: booking.slot_status,
      survey_id: survey.id
    });

    return res.status(201).json({ success: true, data: survey });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const listSurveys = (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, ["Admin", "Management", "Operations", "Supervisor", "Sales", "Client Viewer"]);

    req.db.virtual_technical_surveys = req.db.virtual_technical_surveys || [];
    let list = req.db.virtual_technical_surveys.filter((survey) => canReadSurvey(req.db, actor, survey));

    // Scoping for Client Viewer
    checkSurveyClient(actor);
    if (actor.role === "Client Viewer") {
      list = list.filter((s) => s.client_id === actor.client_id);
    } else if (req.query.client_id) {
      list = list.filter((s) => s.client_id === req.query.client_id);
    }

    if (req.query.status) {
      list = list.filter((s) => s.status === req.query.status);
    }

    return res.json({ success: true, data: list.map((survey) => surveyView(survey, actor)) });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const getSurveyMeetingAccess = async (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, ["Admin", "Management", "Operations", "Supervisor", "Sales", "Client Viewer"]);

    req.db.virtual_technical_surveys = req.db.virtual_technical_surveys || [];
    const survey = req.db.virtual_technical_surveys.find((s) => s.id === req.params.id);

    if (!survey) {
      return res.status(404).json({ success: false, message: "Survey not found" });
    }

    checkSurveyClient(actor, survey.client_id ?? "");
    if (!canReadSurvey(req.db, actor, survey)) return res.status(404).json({ success: false, message: "Survey not found" });
    const endsAt = meetingEndMs(survey.scheduled_at, survey.duration_minutes);
    if (survey.meeting_is_mock || (survey.status && survey.status !== "SCHEDULED")
        || (Number.isFinite(endsAt) && endsAt <= Date.now())) {
      return res.status(409).json({ success: false, message: "This survey has no active video room." });
    }

    const isHost = actor.role !== "Client Viewer"
      && (actor.id === survey.host_specialist_id || ["Admin", "Management"].includes(actor.role));
    const tokenInfo = await generateMeetingToken(
      survey.meeting_room_name, actor.name, isHost, Number.isFinite(endsAt) ? endsAt : undefined
    );
    res.setHeader?.("Cache-Control", "no-store");

    return res.json({
      success: true,
      data: {
        survey_id: survey.id,
        survey_number: survey.survey_number,
        room_url: survey.meeting_room_url,
        token: tokenInfo.token,
        is_mock: tokenInfo.is_mock,
        is_host: isHost
      }
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const completeSurveyWithNotes = (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, ["Admin", "Management", "Operations", "Supervisor", "Sales"]);

    req.db.virtual_technical_surveys = req.db.virtual_technical_surveys || [];
    const survey = req.db.virtual_technical_surveys.find((s) => s.id === req.params.id);

    if (!survey) {
      return res.status(404).json({ success: false, message: "Survey not found" });
    }

    if (!canReadSurvey(req.db, actor, survey)) return res.status(404).json({ success: false, message: "Survey not found" });
    const parseResult = CompleteSurveyWithNotesSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        message: parseResult.error.issues[0]?.message || "Invalid survey notes",
        errors: parseResult.error.issues
      });
    }

    if (survey.status === "CANCELLED") {
      return res.status(409).json({ success: false, message: "This survey was cancelled. Its notes are read-only." });
    }

    const completing = survey.status !== "COMPLETED";
    const val = parseResult.data;
    survey.wear_assessment_notes = val.wear_assessment_notes;
    if (val.wear_depth_mm !== undefined) survey.wear_depth_mm = val.wear_depth_mm;
    if (val.recommended_lining_spec !== undefined) survey.recommended_lining_spec = val.recommended_lining_spec;
    if (val.mark_complete) survey.status = "COMPLETED";
    survey.updated_at = new Date().toISOString();
    survey.notes_reviewed_at = survey.updated_at;
    if (val.mark_complete && completing && survey.service_request_id) {
      updateSurveyNotices(req, survey, "completed");
    }

    const action = val.mark_complete ? "SURVEY_COMPLETED_WITH_NOTES" : "SURVEY_NOTES_SAVED";
    req.store.audit(req.db, actor, "virtual_technical_survey", survey.id, action, null, {
      status: survey.status,
      wear_depth_mm: survey.wear_depth_mm,
      spec: survey.recommended_lining_spec
    });

    return res.json({ success: true, data: survey });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const getSurveySummary = (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, ["Admin", "Management", "Operations", "Supervisor", "Sales"]);

    req.db.virtual_technical_surveys = req.db.virtual_technical_surveys || [];
    const list = req.db.virtual_technical_surveys.filter((survey) => canReadSurvey(req.db, actor, survey));

    const summary = {
      total_surveys: list.length,
      scheduled_surveys: list.filter((s) => s.status === "SCHEDULED").length,
      completed_surveys: list.filter((s) => s.status === "COMPLETED").length,
      quotes_drafted_from_ai: list.filter((s) => Boolean(s.linked_quote_id)).length
    };

    return res.json({ success: true, data: summary });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};
