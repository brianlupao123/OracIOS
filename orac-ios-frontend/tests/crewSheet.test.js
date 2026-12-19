import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EMPTY_CREW_SHEET, addDay, addNamedWorker, buildCrewSheet, cellKey, chooseJob, crewSheetProblems, explainRefusedRows,
  fillEmpty, hasTypedContent, nextJobOnSamePaper, paperDraftGroups, removeDay, removeWorker, requestFor, sheetTotals, typedHours
} from "../src/lib/crewSheetLogic.js";
import { buildPaperSheetFromRows, parseDelimitedText, validateImportBatch } from "../src/lib/timesheetBulkImportLogic.js";
import { paperEvidenceOf, paperReferenceOf, storedPaperId, validatePaperFile } from "../src/lib/paperPhoto.js";

// Fictional people and jobs only.
const profiles = [
  { id: "w1", name: "Rudo Example", trade: "Fitter", staff_id: "260001" },
  { id: "w2", name: "Tino Sample", trade: "Rigger", staff_id: "260002" },
  { id: "w3", name: "Anesu Test", trade: "Welder", staff_id: "260003" }
];
const job = { id: "job-1", dispatch_number: "DC-TEST-1", assigned_technician_ids: ["w1", "w2", "gone"] };
const today = "2026-12-15";
const hours = (form, day, worker, cell) => ({ ...form, cells: { ...form.cells, [cellKey(form.days[day], form.workers[worker])]: cell } });

function twoDaySheet() {
  let form = { ...chooseJob(EMPTY_CREW_SHEET(), job, profiles), paper_reference: " Book 4 sheet 9 ", client_signatory: " Plant Manager " };
  form = { ...form, days: [{ id: "d1", date: "2026-12-10", activity: "Pump overhaul" }] };
  form = hours(form, 0, 0, { normal: "8", ot_15: "2" });
  form = addDay(form);
  return hours(form, 1, 1, { normal: "3.5" });
}

test("the Job Card's crew is the starting list and changing the job keeps people whose hours are typed", () => {
  const form = twoDaySheet();
  assert.deepEqual(form.workers.map((worker) => worker.technician_id), ["w1", "w2"]);
  assert.equal(form.days[1].date, "2026-12-11");
  assert.equal(form.days[1].activity, "Pump overhaul");
  assert.equal(hasTypedContent(form), true);
  assert.equal(hasTypedContent(chooseJob(EMPTY_CREW_SHEET(), job, profiles)), false, "a Job Card alone is not an unfinished sheet");
  const moved = chooseJob(form, { id: "job-2", assigned_technician_ids: ["w3"] }, profiles);
  assert.deepEqual(moved.workers.map((worker) => worker.technician_id), ["w1", "w2", "w3"]);
});

test("one row is sent per worker and date with hours; an absent worker gets no Timesheet", () => {
  const form = twoDaySheet();
  assert.deepEqual(crewSheetProblems(form, { today }), []);
  assert.deepEqual(sheetTotals(form), { rows: 2, hours: 13.5, workers: 2, dates: 2, unlisted: [] });
  assert.deepEqual(buildCrewSheet(form, { submit: true }), {
    client_paper_reference: "Book 4 sheet 9", signatory_name_on_paper: "Plant Manager", submit: true,
    rows: [
      { dispatch_card_id: "job-1", work_date: "2026-12-10", activity: "Pump overhaul", hours_breakdown: { normal: 8, ot_15: 2, ot_20: 0 }, technician_id: "w1" },
      { dispatch_card_id: "job-1", work_date: "2026-12-11", activity: "Pump overhaul", hours_breakdown: { normal: 3.5, ot_15: 0, ot_20: 0 }, technician_id: "w2" }
    ]
  });
});

test("missing details, unreadable hours, a repeated date and a future date stop the review", () => {
  let form = { ...EMPTY_CREW_SHEET(), workers: twoDaySheet().workers };
  const empty = crewSheetProblems(form, { today }).join(" ");
  for (const part of [/Job Card/, /sheet reference/, /client representative/, /enter the work date/, /describe the work/, /hours for at least one worker/]) assert.match(empty, part);
  form = twoDaySheet();
  form = hours(form, 0, 0, { normal: "eight" });
  form = hours(form, 1, 1, { normal: "20", ot_15: "6" });
  form = { ...form, days: form.days.map((day) => ({ ...day, date: "2026-12-16" })) };
  const found = crewSheetProblems(form, { today }).join(" ");
  assert.match(found, /Rudo Example.*between 0 and 24/);
  assert.match(found, /Tino Sample.*between 0 and 24/);
  assert.match(found, /in the future/);
  assert.match(found, /entered twice/);
  assert.equal(typedHours("8,5"), "8.5");
});

test("copying hours fills only empty rows, and removing a date or worker drops their hours", () => {
  const form = twoDaySheet();
  const filled = fillEmpty(form, form.days[0], { normal: "9" });
  assert.equal(filled.cells["d1|w1"].normal, "8");
  assert.equal(filled.cells["d1|w2"].normal, "9");
  assert.equal(sheetTotals(removeDay(filled, filled.days[0])).hours, 3.5);
  assert.equal(sheetTotals(removeWorker(filled, filled.workers[0])).hours, 12.5);
});

test("a name without a worker record is kept as written; a name that has a record must be chosen from the list", () => {
  const form = twoDaySheet();
  assert.match(addNamedWorker(form, "anesu  TEST", "", profiles).error, /has a worker record/);
  assert.match(addNamedWorker(form, "Rudo Example", "", profiles).error, /already on this sheet/);
  const added = hours(addNamedWorker(form, "Casual Person", "Helper", profiles).form, 0, 2, { normal: "4" });
  assert.deepEqual(sheetTotals(added).unlisted, ["Casual Person"]);
  const row = buildCrewSheet(added, { submit: false }).rows.find((item) => item.worker_name);
  assert.equal(row.worker_name, "Casual Person");
  assert.equal(row.worker_category, "Helper");
  assert.ok(!("technician_id" in row));
});

test("a refused row is named by worker and date, and the same content keeps its request reference", () => {
  const form = twoDaySheet();
  assert.deepEqual(explainRefusedRows(form, [{ row: 2, message: "Already entered." }]), ["Tino Sample, 2026-12-11: Already entered."]);
  let count = 0;
  const newId = () => `request-${++count}`;
  const first = requestFor(buildCrewSheet(form, { submit: true }), null, newId);
  assert.equal(requestFor(buildCrewSheet(form, { submit: true }), JSON.parse(JSON.stringify(first)), newId).id, first.id);
  assert.notEqual(requestFor(buildCrewSheet(hours(form, 0, 0, { normal: "7" }), { submit: true }), first, newId).id, first.id);
  assert.ok(first.key.length < 40, "small enough for the on-device draft");
  const next = nextJobOnSamePaper(form);
  assert.equal(next.paper_reference, form.paper_reference);
  assert.deepEqual(next.workers, []);
  assert.deepEqual(next.cells, {});
});

test("direct entry and an Excel paste of the same fictional sheet produce the same rows", () => {
  const form = twoDaySheet();
  const pasted = [
    ["Date", "Technician Name", "Staff ID", "Trade", "Job Card", "Normal Hours", "1.5x OT", "2.0x OT", "Work Description"],
    ["10/12/2026", "Rudo Example", "260001", "Fitter", "DC-TEST-1", "8", "2", "", "Pump overhaul"],
    ["11/12/2026", "", "260002", "Rigger", "DC-TEST-1", "3,5", "", "", "Pump overhaul"]
  ].map((row) => row.join("\t")).join("\n");
  const answers = { 260001: { technician_id: "w1", matches: 1 }, 260002: { technician_id: "w2", matches: 1 } };
  const options = { paper: true, today, idMatches: answers };
  const rows = validateImportBatch(parseDelimitedText(pasted), profiles, [job], "", options);
  assert.deepEqual(rows.map((row) => row.errors), [[], []]);
  const imported = buildPaperSheetFromRows(rows, { reference: form.paper_reference, signatory: form.client_signatory });
  assert.deepEqual(imported, buildCrewSheet(form, { submit: false }));
});

test("an imported ID is held until the server answers, and an unknown or shared ID is refused", () => {
  const row = "Date,Technician Name,National ID,Trade,Job Card,Normal,1.5,2.0,Description\n2026-12-10,Rudo Example,63-1 A 42,Fitter,DC-TEST-1,8,0,0,Pump overhaul";
  const check = (idMatches) => validateImportBatch(parseDelimitedText(row), profiles, [job], "", { paper: true, today, idMatches })[0];
  assert.match(check({}).errors[0], /Checking this ID/);
  assert.match(check({ "631a42": { technician_id: null, matches: 0 } }).errors[0], /does not match/);
  assert.match(check({ "631a42": { technician_id: null, matches: 2 } }).errors[0], /multiple active technicians/);
  assert.match(check({ "631a42": { technician_id: "w2", matches: 1 } }).errors[0], /identify different people/);
  assert.equal(check({ "631a42": { technician_id: "w1", matches: 1 } }).isValid, true);
});

test("a paper import without a work description or with a future date is held for correction", () => {
  const text = "Date,Technician,Trade,Job Card,Normal,1.5,2.0,Description\n2026-12-10,Rudo Example,Fitter,DC-TEST-1,8,0,0,\n2026-12-20,Tino Sample,Rigger,DC-TEST-1,8,0,0,Pump overhaul";
  const [first, second] = validateImportBatch(parseDelimitedText(text), profiles, [job], "", { paper: true, today });
  assert.match(first.errors.join(), /Add the work done/);
  assert.match(second.errors.join(), /in the future/);
});

test("drafts are grouped by the paper they came from", () => {
  const sheet = (id, reference, hoursWorked, photo) => ({ id, hours: hoursWorked, signed_copy_image: photo, paper_entry: { client_paper_reference: reference, signatory_name_on_paper: "Plant Manager" } });
  const groups = paperDraftGroups([sheet("a", "S-2", 8, "/api/paper-files/pf_1"), sheet("b", "S-1", 7.5), sheet("c", "S-2", 3), sheet("d", "S-3", 1)], (item) => item.id !== "d");
  assert.deepEqual(groups.map(({ reference, hours: total, missingPhoto, sheets }) => [reference, total, missingPhoto, sheets.length]), [["S-1", 7.5, 1, 1], ["S-2", 11, 1, 2]]);
});

test("a stored sheet is recognised by its exact link, and a sheet sent on its own may be larger than one inside a form", () => {
  assert.equal(storedPaperId("/api/paper-files/pf_12"), "pf_12");
  for (const other of ["/api/paper-files/../users", "https://x.test/api/paper-files/pf_1", "", null]) assert.equal(storedPaperId(other), "");
  assert.equal(paperEvidenceOf({ signed_copy_url: "/api/paper-files/pf_12" }).length, 1);
  assert.equal(paperReferenceOf({ paper_entry: { client_paper_reference: "Book 4" } }), "Book 4");
  const pdf = { name: "sheet.pdf", type: "application/pdf", size: 3_000_000 };
  assert.equal(validatePaperFile(pdf).ok, false);
  assert.equal(validatePaperFile(pdf, { sheet: true }).ok, true);
  assert.equal(validatePaperFile({ ...pdf, size: 6_000_000 }, { sheet: true }).ok, false);
});

test("a signed crew sheet can record the client supervisor's signature as approval, only when asked and with the photo", async () => {
  const fs = await import("node:fs");
  const modal = fs.readFileSync(new URL("../src/components/CrewSheetModal.jsx", import.meta.url), "utf8");
  assert.match(modal, /const \[clientSigned, setClientSigned\] = useState\(false\);/, "never assumed");
  assert.match(modal, /const signedApproval = submit && clientSigned;/);
  assert.match(modal, /\.\.\.\(signedApproval \? \{ confirm_client_signature: true \} : \{\}\)/);
  assert.match(modal, /\{photo && \(\s*<Field id="crew-client-signed" label="The client supervisor signed this paper to approve the work for invoicing\.">/);
  assert.match(modal, /setPhoto\(""\); setClientSigned\(false\);/, "a new sheet starts unticked");
});
