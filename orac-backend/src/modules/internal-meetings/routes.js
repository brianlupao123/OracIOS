import { isAvailableStaff, updateMeetingNotices } from "./notices.js";
import { Router } from "express";
import { z } from "zod";
import { roles } from "../../permissions.js";
import { validate } from "../../middleware/validate.js";
import { generateMeetingToken, provisionDailyRoom, surveyStartMs } from "../../services/videoMeetingService.js";
import { checkSpecialistConflict } from "../../controllers/surveyController.js";
import { hasMeetingConflict } from "./schedule.js";

const meetingRequestSchema = z.object({
  title: z.string().trim().min(1).max(120),
  type: z.enum(["staff", "leadership"]),
  scheduled_at: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Enter a valid meeting time in Zimbabwe time."),
  duration_minutes: z.number().int().min(15).max(240),
  attendee_ids: z.array(z.string().min(1).max(150)).min(1).max(30),
  request_id: z.string().uuid()
}).strict();

const meetings = (db) => db.internal_meetings || [];
const canView = (meeting, actor) => meeting.organizer_id === actor.id || meeting.attendee_ids.includes(actor.id);
const notFound = (res) => res.status(404).json({ success: false, message: "Meeting not found." });

function participant(db, id) {
  const user = db.users.find((item) => item.id === id);
  return { id, name: user?.name || "Former staff member" };
}

function meetingView(db, meeting, actor) {
  return {
    id: meeting.id,
    title: meeting.title,
    type: meeting.type,
    scheduled_at: meeting.scheduled_at,
    ends_at: meeting.ends_at,
    duration_minutes: meeting.duration_minutes,
    status: meeting.status,
    organizer: participant(db, meeting.organizer_id),
    attendees: meeting.attendee_ids.map((id) => participant(db, id)),
    can_manage: meeting.organizer_id === actor.id,
    video_available: !meeting.meeting_is_mock && meeting.status === "scheduled"
  };
}

const router = Router();
router.use("/internal-meetings", (req, res, next) => {
  const actor = req.db.users.find((user) => user.id === req.user?.id);
  if (!isAvailableStaff(actor)) return res.status(403).json({ success: false, message: "Internal Meetings is available to company staff." });
  res.set("Cache-Control", "no-store");
  req.meetingActor = actor;
  next();
});

router.get("/internal-meetings", (req, res) => {
  const actor = req.meetingActor;
  const records = meetings(req.db).filter((meeting) => canView(meeting, actor))
    .sort((left, right) => left.scheduled_at.localeCompare(right.scheduled_at));
  res.json({ success: true, data: records.map((meeting) => meetingView(req.db, meeting, actor)) });
});

router.get("/internal-meetings/attendees", (req, res) => {
  const options = req.db.users.filter((user) => user.id !== req.meetingActor.id && isAvailableStaff(user) && Boolean(user.email))
    .map(({ id, name }) => ({ id, name }))
    .sort((left, right) => String(left.name || "").localeCompare(String(right.name || "")));
  res.json({ success: true, data: options });
});

router.post("/internal-meetings", validate(meetingRequestSchema), async (req, res, next) => {
  try {
    const actor = req.meetingActor;
    const { request_id, title, type, scheduled_at, duration_minutes } = req.body;
    if (type === "leadership" && actor.role !== roles.MANAGEMENT) {
      return res.status(403).json({ success: false, message: "Only Management can organize leadership meetings." });
    }
    const start = surveyStartMs(scheduled_at);
    if (!Number.isFinite(start) || new Date(start + 120 * 60_000).toISOString().slice(0, 16) !== scheduled_at) {
      return res.status(400).json({ success: false, message: "Enter a valid meeting time in Zimbabwe time." });
    }
    const end = start + duration_minutes * 60_000;
    const attendeeIds = [...new Set(req.body.attendee_ids)].sort();
    const startingAt = new Date(start).toISOString();
    const existing = meetings(req.db).find((meeting) => meeting.organizer_id === actor.id && meeting.request_id === request_id);
    if (existing) {
      const sameBooking = existing.title === title && existing.type === type && existing.scheduled_at === startingAt
        && existing.duration_minutes === duration_minutes && JSON.stringify(existing.attendee_ids) === JSON.stringify(attendeeIds);
      if (!sameBooking) return res.status(409).json({ success: false, message: "This booking reference belongs to a different meeting." });
      return res.json({ success: true, data: meetingView(req.db, existing, actor) });
    }
    if (start <= Date.now()) return res.status(400).json({ success: false, message: "Choose a future meeting time." });

    const directory = new Map(req.db.users.map((user) => [user.id, user]));
    if (attendeeIds.some((id) => id === actor.id || !isAvailableStaff(directory.get(id)) || !directory.get(id).email)) {
      return res.status(400).json({ success: false, message: "Choose attendees from the current staff list." });
    }
    const participants = [actor.id, ...attendeeIds];
    const busy = participants.some((id) => hasMeetingConflict(meetings(req.db), id, start, end)
      || checkSpecialistConflict(req.db.virtual_technical_surveys, id, start, duration_minutes));
    if (busy) {
      return res.status(409).json({ success: false, message: "One or more participants are already booked at that time." });
    }

    const id = req.store.id("meeting");
    const room = await provisionDailyRoom(id, "orac-internal-" + id, duration_minutes, startingAt);
    const meeting = {
      id, request_id, title, type, scheduled_at: startingAt, ends_at: new Date(end).toISOString(), duration_minutes,
      organizer_id: actor.id, attendee_ids: attendeeIds, status: "scheduled",
      meeting_room_name: room.room_name, meeting_room_url: room.room_url, meeting_is_mock: room.is_mock,
      created_at: new Date().toISOString()
    };
    (req.db.internal_meetings ||= []).push(meeting);
    updateMeetingNotices(req, meeting);
    req.store.audit(req.db, actor, "internal_meeting", id, "INTERNAL_MEETING_BOOKED", null, { status: meeting.status });
    res.status(201).json({ success: true, data: meetingView(req.db, meeting, actor) });
  } catch (err) {
    next(err);
  }
});

router.post("/internal-meetings/:id/cancel", (req, res) => {
  const actor = req.meetingActor;
  const meeting = meetings(req.db).find((item) => item.id === req.params.id && canView(item, actor));
  if (!meeting) return notFound(res);
  if (meeting.organizer_id !== actor.id) return res.status(403).json({ success: false, message: "Only the organizer can cancel this meeting." });
  if (meeting.status === "cancelled") return res.json({ success: true, data: meetingView(req.db, meeting, actor) });
  if (surveyStartMs(meeting.scheduled_at) <= Date.now()) {
    return res.status(409).json({ success: false, message: "Only upcoming meetings can be cancelled here." });
  }
  meeting.status = "cancelled";
  meeting.cancelled_at = new Date().toISOString();
  updateMeetingNotices(req, meeting);
  req.store.audit(req.db, actor, "internal_meeting", meeting.id, "INTERNAL_MEETING_CANCELLED", { status: "scheduled" }, { status: "cancelled" });
  res.json({ success: true, data: meetingView(req.db, meeting, actor) });
});

router.get("/internal-meetings/:id/room", async (req, res, next) => {
  try {
    const actor = req.meetingActor;
    const meeting = meetings(req.db).find((item) => item.id === req.params.id && canView(item, actor));
    if (!meeting) return notFound(res);
    const now = Date.now();
    const start = surveyStartMs(meeting.scheduled_at);
    const end = surveyStartMs(meeting.ends_at);
    if (meeting.status !== "scheduled" || meeting.meeting_is_mock || !Number.isFinite(start) || !Number.isFinite(end) || end <= now) {
      return res.status(409).json({ success: false, message: "This meeting has no active video room." });
    }
    if (now < start) return res.status(409).json({ success: false, message: "The room opens at the scheduled start time." });
    const access = await generateMeetingToken(meeting.meeting_room_name, actor.name, meeting.organizer_id === actor.id, end);
    if (access.is_mock || !access.token || !meeting.meeting_room_url) {
      return res.status(503).json({ success: false, message: "Live video is unavailable for this meeting." });
    }
    res.json({ success: true, data: { room_url: meeting.meeting_room_url, token: access.token } });
  } catch (err) {
    next(err);
  }
});

export default router;
