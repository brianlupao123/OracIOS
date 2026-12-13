import { surveyStartMs } from "../../services/videoMeetingService.js";

export function hasMeetingConflict(meetings, participantId, start, end) {
  return (meetings || []).some((meeting) =>
    meeting.status === "scheduled"
    && (meeting.organizer_id === participantId || meeting.attendee_ids.includes(participantId))
    && start < surveyStartMs(meeting.ends_at)
    && end > surveyStartMs(meeting.scheduled_at)
  );
}
