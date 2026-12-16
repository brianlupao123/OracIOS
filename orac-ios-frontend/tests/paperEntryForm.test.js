import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPaperPayload, EMPTY_PAPER_FORM, entrySourceOf, paperReferenceOf, validatePaperEntry } from "../src/lib/paperEntryLogic.js";

const worker = { id: "fixture-worker-1", name: "Fictional Worker", trade: "Boilermaker" };
const entry = {
  ...EMPTY_PAPER_FORM(),
  dispatch_card_id: "fixture-job-1",
  technician_id: worker.id,
  work_date: "2026-12-14",
  activity: "Replaced a bearing",
  normal: "3",
  paper_reference: " Booklet 4 - Sheet 1 ",
  client_signatory: " Fictional Client Representative ",
  technician_trade: worker.trade,
  national_id: "fictional-id",
  client_request_id: "fixture-paper-entry-1"
};

test("Sales can save a draft with the strict paper fields and add the photo later", () => {
  assert.deepEqual(validatePaperEntry(entry, worker), []);
  assert.deepEqual(buildPaperPayload(entry, worker), {
    source: "paper_entry", client_paper_reference: "Booklet 4 - Sheet 1", signatory_name_on_paper: "Fictional Client Representative",
    work_date: entry.work_date, activity: entry.activity, hours_breakdown: { normal: 3, ot_15: 0, ot_20: 0 },
    client_request_id: entry.client_request_id, submit: false, technician_id: worker.id, worker_name: worker.name, worker_category: worker.trade
  });
  assert.match(validatePaperEntry({ ...entry, client_signatory: "" }, worker)[0], /client representative/);
  assert.match(validatePaperEntry(entry, worker, { submit: true })[0], /photo of the signed sheet/);
});

test("paper submission sends the photo, paper sign-off and optional times", () => {
  const signed = { ...entry, signed_copy_image: "data:image/png;base64,AA==", start_time: "07:00", end_time: "10:00" };
  assert.deepEqual(validatePaperEntry(signed, worker, { submit: true }), []);
  const payload = buildPaperPayload(signed, worker, { submit: true });
  assert.equal(payload.submit, true);
  assert.equal(payload.signed_copy_image, signed.signed_copy_image);
  assert.deepEqual(payload.signatures.employee, { name: worker.name, date: entry.work_date, method: "paper_scan" });
  assert.equal(payload.start_time, "07:00");
  assert.equal(payload.end_time, "10:00");
  assert.equal(payload.hours_breakdown.normal, 3);
});

test("paper source and reference are visible for current and legacy records", () => {
  for (const record of [
    { source: "paper_entry", paper_entry: { client_paper_reference: "Old booklet 7" } },
    { entry_source: "paper_verified", paper_ref: "Old booklet 7" }
  ]) {
    assert.equal(entrySourceOf(record), "paper");
    assert.equal(paperReferenceOf(record), "Old booklet 7");
  }
  assert.equal(entrySourceOf({ source: "attendance" }), "site_digital");
});
