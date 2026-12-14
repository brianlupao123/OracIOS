import test from "node:test";
import assert from "node:assert/strict";
import { summarizeClockResult } from "../src/attendanceModel.js";
import { timesheetPrefillFromAttendance } from "../src/lib/timesheetFormLogic.js";

const shift = {
  event: { id: "out-a", event_type: "clock_out", capture_channel: "self_phone" },
  technician: { id: "tech-a", name: "Fictional Technician" },
  state: "out",
  timesheet_context: {
    dispatch_card_id: "job-a", work_date: "2026-12-13", clock_out_event_id: "out-a",
    staff_id: "ORW-ABC123", trade: "Fitter"
  }
};
const session = {
  status: "closed", technician_id: "tech-a", site_date: "2026-12-13", flags: [],
  event_ids: ["in-a", "out-a"], clock_in: { event_id: "in-a" }, clock_out: { event_id: "out-a" },
  suggested_start_time: "07:00", suggested_end_time: "16:00"
};

test("self clock-out carries verified job and worker context into the matched Timesheet", () => {
  const { timesheetContext } = summarizeClockResult(shift, {});
  assert.equal(timesheetContext.dispatchCardId, "job-a");
  assert.equal(timesheetContext.staffId, "ORW-ABC123");
  assert.deepEqual(timesheetPrefillFromAttendance(timesheetContext, [session]), {
    attendance_evidence_ids: ["in-a", "out-a"], start_time: "07:00", end_time: "16:00"
  });
  for (const unrelated of [
    { ...session, technician_id: "tech-b" },
    { ...session, site_date: "2026-12-14" },
    { ...session, clock_out: { event_id: "out-b" } },
    { ...session, flags: ["longer_than_max_shift"] }
  ]) assert.equal(timesheetPrefillFromAttendance(timesheetContext, [unrelated]), null);
});

test("the shared kiosk cannot start a personal Timesheet and overnight attendance does not guess hours", () => {
  assert.equal(summarizeClockResult({
    ...shift, event: { ...shift.event, capture_channel: "shared_kiosk" }
  }, {}).timesheetContext, undefined);
  const { timesheetContext } = summarizeClockResult(shift, {});
  assert.deepEqual(timesheetPrefillFromAttendance(timesheetContext, [
    { ...session, suggested_start_time: "23:30", suggested_end_time: null }
  ]), { attendance_evidence_ids: ["in-a", "out-a"] });
});
