// Batch 4.2 (B4g): Artisan Vault technician chooser.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chooserStateFromResult, pickTechnician, chooserHint } from "../src/lib/technicianChooserModel.js";
const page = readFileSync(new URL("../src/pages/ArtisanVaultPage.jsx", import.meta.url), "utf8");

const DATA = [{ id: "t1", first_name: "Demo", last_name: "Fitter", technician_trade: "Fitter", national_id: "00-0000000-X-00", is_active: true }, { id: "t2", name: "Demo Welder", trade: "Welder" }];

test("list -> ready options labelled name (trade) with no national ID in the label", () => {
  const s = chooserStateFromResult({ data: DATA });
  assert.equal(s.status, "ready");
  assert.deepEqual(s.options.map((o) => o.label), ["Demo Fitter (Fitter)", "Demo Welder (Welder)"]);
  assert.equal(s.options.some((o) => /00-0000000/.test(o.label)), false);
});

test("403 means the role may not read the list (typed fallback); other errors are failures (retry)", () => {
  assert.equal(chooserStateFromResult({ error: Object.assign(new Error("Forbidden"), { status: 403 }) }).status, "unavailable");
  assert.equal(chooserStateFromResult({ error: new Error("Could not reach the server") }).status, "failed");
  assert.equal(chooserStateFromResult({ data: [] }).status, "empty");
  assert.match(chooserHint("empty"), /^No technicians available to you/);
});

test("picking sets ID and name together; an unknown ID clears both", () => {
  const { options } = chooserStateFromResult({ data: DATA });
  assert.deepEqual(pickTechnician(options, "t2"), { technician_id: "t2", technician_name: "Demo Welder" });
  assert.deepEqual(pickTechnician(options, "zzz"), { technician_id: "", technician_name: "" });
});

test("all three Artisan Vault Technician fields use the chooser and keep their ids", () => {
  for (const id of ["artisan-technician-id", "artisan-technician-id-2", "artisan-technician-id-3"]) assert.match(page, new RegExp(`idField="${id}"`));
  assert.equal(/<input id="artisan-technician-id/.test(page), false);
  assert.equal(/localStorage|sessionStorage/.test(page), false);
});
