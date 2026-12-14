// Codex review on b9c71e0 (split shift): the Timesheet form keeps every clock session visible, never collapses a
// split day into one window, and never replaces times a person entered. Fictional data only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { attachClockEvidence, isSplitClockDay } from "../src/lib/timesheetFormLogic.js";

const morning = { event_ids: ["in-am", "out-am"], suggested_start_time: "07:00", suggested_end_time: "11:00" };
const afternoon = { event_ids: ["in-pm", "out-pm"], suggested_start_time: "13:00", suggested_end_time: "17:00" };

test("a split day links every clock event but is never prefilled as one window", () => {
  assert.equal(isSplitClockDay([morning, afternoon]), true);
  assert.deepEqual(attachClockEvidence({ start_time: "", end_time: "" }, [morning, afternoon]),
    { attendance_evidence_ids: ["in-am", "out-am", "in-pm", "out-pm"] });
});

test("a reviewer's times are never replaced (Codex's 07:15 correction)", () => {
  const corrected = { start_time: "07:15", end_time: "11:00", attendance_evidence_ids: ["in-am", "out-am"] };
  assert.deepEqual(attachClockEvidence(corrected, [morning]), { attendance_evidence_ids: ["in-am", "out-am"] });
  assert.deepEqual(attachClockEvidence(corrected, [morning, afternoon]), { attendance_evidence_ids: ["in-am", "out-am", "in-pm", "out-pm"] });
});

test("a single complete session still prefills empty times; an open or overnight one does not", () => {
  assert.equal(isSplitClockDay([morning]), false);
  assert.deepEqual(attachClockEvidence({ start_time: "", end_time: "" }, [morning]),
    { attendance_evidence_ids: ["in-am", "out-am"], start_time: "07:00", end_time: "11:00" });
  assert.deepEqual(attachClockEvidence({}, [{ event_ids: ["in-n", "out-n"], suggested_start_time: "23:30", suggested_end_time: null }]),
    { attendance_evidence_ids: ["in-n", "out-n"] });
  assert.deepEqual(attachClockEvidence({}, []), { attendance_evidence_ids: [] });
  assert.deepEqual(attachClockEvidence({ attendance_evidence_ids: ["stale-other-job"] }, [morning]).attendance_evidence_ids, ["in-am", "out-am"],
    "links are replaced by the events on file for this worker, Job Card and date, as before");
});

test("the form uses the safe helper, lists every session and explains a split day", () => {
  const modal = readFileSync(new URL("../src/components/TimesheetFormModal.jsx", import.meta.url), "utf8");
  assert.match(modal, /onClick=\{\(\) => set\(attachClockEvidence\(form, clockEvidence\)\)\}/);
  assert.doesNotMatch(modal, /firstClosed/, "the old first-session prefill is gone");
  assert.match(modal, /data-evidence="timesheet-split-sessions"/);
  assert.match(modal, /clockEvidence\.map\(\(s, idx\) =>/);
});
