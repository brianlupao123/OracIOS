// Batch 5.4 (B5f): the seven controls the route-wide scan found without a label now have one.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

test("company profile inputs are tied to their labels and help text", () => {
  const s = read("src/pages/AdminPage.jsx");
  assert.match(s, /<label htmlFor=\{`company-\$\{field\.key\}`\}/);
  assert.match(s, /id=\{`company-\$\{field\.key\}`\}\s*aria-describedby=\{field\.help \? `company-\$\{field\.key\}-hint` : undefined\}/);
});

test("procurement line items have visible persistent labels (not placeholder-only) in a named group", () => {
  const s = read("src/pages/ProcurementPage.jsx");
  assert.match(s, /role="group" aria-labelledby="proc-item-details-heading"/);
  for (const t of ["Item name", "Quantity", "Estimated unit cost (USD)", "Unit of measure"]) assert.match(s, new RegExp(`<span>${t.replace(/[()]/g, "\\$&")}</span>`));
});

test("paper-entry file inputs are named and left out of the tab order (the visible buttons operate them)", () => {
  for (const form of ["PaperEntryModal", "CrewSheetModal", "TimesheetBulkImportModal", "PaperDraftsPanel", "InvoicePackPanel"]) assert.match(read(`src/components/${form}.jsx`), /<PaperPhotoField /);
  const s = read("src/components/PaperPhotoField.jsx");
  assert.match(s, /-camera`\}[^>]*tabIndex=\{-1\} aria-label=\{portrait \? "Take a staff photo" : document \? "Take a photo of the document" : "Take a photo of the signed paper"\}/);
  assert.match(s, /-upload`\}[^>]*tabIndex=\{-1\} aria-label=\{portrait \? "Upload a staff photo" : document \? "Choose a picture or PDF of the document" : "Upload a picture or PDF scan of the signed paper"\}/);
});
