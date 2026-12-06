// Batch 4.3 (B4e): device-only trade rates are labelled as such; reset confirm is in-page; labels tied to inputs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const modal = readFileSync(new URL("../src/components/TradesAndRatesModal.jsx", import.meta.url), "utf8");
const master = readFileSync(new URL("../src/tradeMaster.js", import.meta.url), "utf8");

test("the modal says plainly that rates are kept on this device, not in the company record", () => {
  assert.match(modal, /title="Saved on this device only"/);
  assert.match(modal, /not in the company record/);
});

test("reset asks in the page (ConfirmDialog), never with a browser confirm box", () => {
  assert.equal(/\bconfirm\(/.test(modal.replace(/ConfirmDialog|setConfirmReset|confirmReset|confirmText/g, "")), false);
  assert.match(modal, /<ConfirmDialog isOpen=\{confirmReset\}/);
});

test("every rate input has a label tied to it", () => {
  for (const id of ["trade-hourly-rate", "trade-ot15-rate", "trade-ot20-rate", "trade-description"]) {
    assert.match(modal, new RegExp(`htmlFor="${id}"`)); assert.match(modal, new RegExp(`id="${id}"`));
  }
});

test("trade names match trimmed and case-insensitively, so a padded name cannot create a duplicate profile", () => {
  assert.match(master, /t\.name\.trim\(\)\.toLowerCase\(\) === String\(updatedTrade\.name\)\.trim\(\)\.toLowerCase\(\)/);
});
