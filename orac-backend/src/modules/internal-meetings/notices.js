import { roles } from "../../permissions.js";
import { eligibleHost } from "../surveys/assignments.js";

const internalRoles = new Set([
  roles.ADMIN, roles.MANAGEMENT, roles.SALES, roles.FINANCE, roles.OPERATIONS,
  roles.SUPERVISOR, roles.TECHNICIAN, roles.PROCUREMENT, roles.FLEET, roles.HSE, roles.HR
].filter(Boolean));
export const isAvailableStaff = user => Boolean(user && user.is_active !== false && internalRoles.has(user.role));
const day = 24 * 60 * 60 * 1000;

// These are private portal notifications only. The existing bell reads them on
// its normal refresh. Future notifications are invisible even to mark-all-read.
export function updateMeetingNotices({ db, store }, meeting) {
  db.notifications = (db.notifications || []).filter(entry =>
    !(entry.entity_id === meeting.id && entry.entity_type === "internal_meeting" && entry.booking_notice));
  const cancelled = meeting.status === "cancelled";
  const at = cancelled ? meeting.cancelled_at : meeting.created_at;
  const start = Date.parse(meeting.scheduled_at);
  const when = new Date(start).toLocaleString("en-GB", { timeZone: "Africa/Harare", dateStyle: "medium", timeStyle: "short" });
  const add = (type, title, date) => db.notifications.push({
    id: store.id("notif"), entity_type: "internal_meeting", entity_id: meeting.id,
    booking_notice: true, type, title, message: when + " CAT. Open Internal Meetings for details.",
    target_roles: [], read_by: [], severity: "info", created_at: date
  });
  if (cancelled) add("meeting_cancelled", "Meeting cancelled", at);
  else {
    add("meeting_invite", "Meeting invitation", at);
    if (start - day > Date.parse(at)) add("meeting_reminder", "Upcoming meeting", new Date(start - day).toISOString());
  }
}

export function bookingNoticeVisible(db, user, notice, now) {
  if (!user?.id || !db.users?.includes(user) || !(Date.parse(notice.created_at) <= now)) return false;
  if (notice.entity_type === "internal_meeting") {
    const meeting = db.internal_meetings?.find(row => row.id === notice.entity_id);
    if (!meeting || !isAvailableStaff(user)) return false;
    const attendee = meeting.attendee_ids.includes(user.id);
    if (notice.type === "meeting_cancelled") return attendee && meeting.status === "cancelled";
    if (meeting.status !== "scheduled" || now >= Date.parse(meeting.scheduled_at)) return false;
    return attendee || (notice.type === "meeting_reminder" && meeting.organizer_id === user.id);
  }
  if (notice.entity_type !== "virtual_technical_survey") return false;
  const survey = db.virtual_technical_surveys?.find(row => row.id === notice.entity_id);
  if (!survey || survey.status !== "SCHEDULED" || now >= Date.parse(survey.scheduled_at)) return false;
  if (notice.user_id) {
    return notice.user_id === user.id && survey.host_specialist_id === user.id && eligibleHost(db, user, survey.client_id);
  }
  return user.role === "Client Viewer" && !!user.client_id &&
    notice.client_id === user.client_id && user.client_id === survey.client_id;
}
