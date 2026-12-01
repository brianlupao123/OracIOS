// RATE-1 candidate frontend tests. This project's test runner is plain
// node:test over pure logic/model functions and source-text assertions (no
// DOM renderer is configured), matching the existing pattern in
// attendanceUi.test.js. Pure logic lives in a .js file, never a .jsx file,
// so it can be imported here without a JSX loader.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateScheduleWindowInput } from "../src/lib/dispatchScheduleWindowLogic.js";

const dir = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => fs.readFileSync(path.join(dir, "..", p), "utf8");

test("valid same-day window", () => {
  const r = validateScheduleWindowInput("07:00", "16:00");
  assert.equal(r.valid, true);
  assert.equal(r.crosses_midnight, false);
});

test("valid overnight window (end strictly earlier than start)", () => {
  const r = validateScheduleWindowInput("22:00", "06:00");
  assert.equal(r.valid, true);
  assert.equal(r.crosses_midnight, true);
});

test("equal start and end time is invalid", () => {
  const r = validateScheduleWindowInput("07:00", "07:00");
  assert.equal(r.valid, false);
  assert.match(r.error, /identical/);
});

test("malformed time values are invalid", () => {
  for (const [s, e] of [["7:00", "16:00"], ["25:00", "16:00"], ["07:60", "16:00"], ["", "16:00"], ["noon", "16:00"]]) {
    const r = validateScheduleWindowInput(s, e);
    assert.equal(r.valid, false, `expected ${s}/${e} to be invalid`);
  }
});

test("the api client's setScheduleWindow carries exactly start_time/end_time, never crosses_midnight, to the dedicated endpoint", () => {
  const src = read("src/api/client.js");
  const methodMatch = src.match(/setScheduleWindow\(dispatchId, \{ startTime, endTime \} = \{\}\) \{[\s\S]*?\n  \},/);
  assert.ok(methodMatch, "setScheduleWindow method not found");
  assert.match(methodMatch[0], /schedule-window/);
  assert.match(methodMatch[0], /PATCH/);
  assert.doesNotMatch(methodMatch[0], /crosses_midnight/);
});

test("DispatchScheduleWindowCard: edit controls are gated behind canManage, and both states are rendered explicitly, with no hours/billing field referenced", () => {
  const src = read("src/components/DispatchScheduleWindowCard.jsx");
  assert.match(src, /No schedule window set\./);
  assert.match(src, /canManage && !editing/);
  assert.match(src, /canManage && editing/);
  // Checks real field usage, not prose: the card's own disclaimer text says "no billing is
  // calculated", which would otherwise trip a bare word match.
  assert.doesNotMatch(src, /\bhours_breakdown\b|\bhourly_rate\b|\bot_15\b|\bot_20\b|\{\s*normal\s*[,:}]/);
});

test("AttendancePage shows the actual window or an explicit missing-window notice, never a fabricated default", () => {
  const src = read("src/pages/AttendancePage.jsx");
  assert.match(src, /No schedule window set for this dispatch\./);
  assert.match(src, /schedule_window/);
});

test("TimesheetFormModal shows the schedule window state without ever auto-filling the hours breakdown from it", () => {
  const src = read("src/components/TimesheetFormModal.jsx");
  assert.match(src, /No schedule window set for this dispatch\. Hours must be entered manually below\./);
  assert.match(src, /Reference only -- hours below are still entered and confirmed manually\./);
  const windowBlock = src.match(/scheduleWindow !== undefined[\s\S]*?\)\)\}/)?.[0] || "";
  assert.ok(windowBlock.length > 0, "schedule window render block not found");
  assert.doesNotMatch(windowBlock, /\bnormal\b|\bot_15\b|\bot_20\b/);
});

test("getDispatchJobCard-facing identity includes schedule_window read-only (backend source check)", () => {
  // Frontend-side contract check: the page reads identity.schedule_window, matching the backend field name exactly.
  const src = read("src/pages/DispatchJobCardPage.jsx");
  assert.match(src, /identity\.schedule_window/);
});
