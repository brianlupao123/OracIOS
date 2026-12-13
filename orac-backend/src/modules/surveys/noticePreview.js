// Local template proof only. No delivery adapter, scheduler or communication_queue writes.
// Rebuild from current records so a cancelled or replaced appointment never becomes due.
const HOUR = 3_600_000;

export function surveyNoticeQueue(surveys, { reminderHours = 24 } = {}) {
  if (!Number.isInteger(reminderHours) || reminderHours < 1 || reminderHours > 168) {
    throw new RangeError("Choose a reminder lead time from 1 to 168 hours.");
  }
  const jobs = new Map();
  for (const survey of surveys) {
    if (survey.status !== "SCHEDULED" || !survey.confirmed_at || !survey.service_request_id) continue;
    const confirmed = Date.parse(survey.confirmed_at);
    const start = Date.parse(survey.scheduled_at);
    if (!Number.isFinite(confirmed) || !Number.isFinite(start) || start <= confirmed) continue;
    const when = new Intl.DateTimeFormat("en-GB", {
      dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Harare"
    }).format(start);
    const enqueue = (kind, due, subject) => {
      const key = [survey.id, survey.schedule_revision, kind].join("/");
      jobs.set(key, {
        key, kind, due, expires: start, requestId: survey.service_request_id,
        subject, body: survey.survey_number + " is scheduled for " + when
          + " (Zimbabwe time). Open your service request in the portal to view the appointment."
      });
    };
    enqueue("confirmation", confirmed, "Technical survey confirmed");
    const reminder = start - reminderHours * HOUR;
    // A late confirmation already serves as the reminder.
    if (reminder > confirmed) enqueue("reminder", reminder, "Upcoming technical survey");
  }
  return [...jobs.values()].sort((a, b) => a.due - b.due);
}

export function previewDueSurveyNotices(surveys, { now, seen, reminderHours }) {
  const due = [];
  for (const job of surveyNoticeQueue(surveys, { reminderHours })) {
    if (now >= job.due && now < job.expires && !seen.has(job.key)) {
      seen.add(job.key);
      due.push({ ...job, dryRun: true });
    }
  }
  return due;
}
