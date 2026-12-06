// Batch 3.3 (B3c): name-only roster entry has a persistent label and a quiet hint; reconcile uses an in-page confirm.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const page = readFileSync(new URL("../src/pages/WorksheetRegisterPage.jsx", import.meta.url), "utf8");

test("the name-only entry has a real label tied to the input (not a placeholder) and a described hint", () => {
  assert.match(page, /<label htmlFor="register-manual-name"[^>]*>Add employee by name \(no linked account\)<\/label>/);
  assert.match(page, /<input id="register-manual-name" aria-describedby="register-manual-name-hint"/);
  assert.equal(/placeholder="Add employee by name/.test(page), false);
});

test("hint says what the server actually does with a name-only row (no full stop, GOV.UK hint style)", () => {
  // Source: worksheetRegisterLogic.js matches by normalised name and warns that overlap checks cannot run.
  assert.match(page, /Matched to Timesheets by name only, so overlap checks against billed time cannot run for this person<\/p>/);
});

test("reconciliation evidence is confirmed in the page, not with a browser confirm box", () => {
  assert.equal(/window\.confirm/.test(page), false);
  assert.match(page, /<ConfirmDialog isOpen=\{confirmReconcile && Boolean\(detail\)\}/);
  assert.match(page, /This does not bill anything\./);
});
