// Batch 3.2 (B3b): Admin client and entity forms - required fields, server refusals pointed at their field, no alert().
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ENTITY_FORM_FIELDS, entityFieldIds, validateEntityFields, validateClientFields, fieldForServerMessage, withoutProblems } from "../src/adminEntityFormModel.js";
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

test("field names match the backend schema names used by the old form (payload unchanged)", () => {
  assert.deepEqual(ENTITY_FORM_FIELDS.catalog_items.map((f) => f.name), ["item_code", "item_name", "unit_price"]);
  assert.deepEqual(ENTITY_FORM_FIELDS.equipment_tags.map((f) => f.name), ["tag_code", "equipment_name"]);
  assert.deepEqual(ENTITY_FORM_FIELDS.plants.map((f) => f.name), ["name", "plant_code"]);
  assert.deepEqual(ENTITY_FORM_FIELDS.plant_sections.map((f) => f.name), ["name", "section_code"]);
  assert.deepEqual(ENTITY_FORM_FIELDS.mine_sites.map((f) => f.name), ["name", "location"]);
});

test("missing parent and required fields each give one specific problem", () => {
  const p = validateEntityFields("equipment_tags", { tag_code: " ", equipment_name: "" }, { parentField: "plant_section_id", parentId: "", parentNoun: "plant section" });
  assert.deepEqual(p.map((x) => x.field), ["parent", "tag_code", "equipment_name"]);
  assert.equal(p[0].message, "Select a plant section");
  assert.equal(p[1].message, "Enter the tag code");
  assert.deepEqual(validateEntityFields("mine_sites", { name: "Site A", location: "" }), []);
});

test("unit price must be a number and not negative (mirrors the server guard)", () => {
  assert.equal(validateEntityFields("catalog_items", { item_code: "A", item_name: "B", unit_price: "-1" })[0].message, "Unit price cannot be negative");
  assert.equal(validateEntityFields("catalog_items", { item_code: "A", item_name: "B", unit_price: "abc" })[0].message, "Unit Price must be a number");
});

test("client form: name required, email optional but must look like an email", () => {
  assert.deepEqual(validateClientFields({ name: "", email: "" }).map((x) => x.field), ["name"]);
  assert.deepEqual(validateClientFields({ name: "North", email: "not-an-email" }).map((x) => x.field), ["email"]);
  assert.deepEqual(validateClientFields({ name: "North", email: "" }), []);
});

test("server refusals point at the right field (duplicate tag code is decided by the server only)", () => {
  assert.equal(fieldForServerMessage("equipment_tags", 'Equipment tag code "P-1" is already used by "p-1" for this mine site.'), "tag_code");
  assert.equal(fieldForServerMessage("catalog_items", "Unit price cannot be negative."), "unit_price");
  assert.equal(fieldForServerMessage("plants", "Something unexpected"), null);
  assert.deepEqual(withoutProblems([{ field: "a" }, { field: "b" }], "a"), [{ field: "b" }]);
});

test("every field id is unique per entity", () => {
  for (const e of Object.keys(ENTITY_FORM_FIELDS)) { const ids = Object.values(entityFieldIds(e)); assert.equal(new Set(ids).size, ids.length, e); }
});

test("no browser alert() remains on the Admin client and entity forms; failures stay inside the dialog", () => {
  for (const f of ["src/pages/AdminEntitiesTab.jsx", "src/pages/AdminPage.jsx"]) {
    const src = read(f);
    assert.equal(/\balert\(/.test(src), false, f);
    assert.match(src, /<ErrorSummary /, f);
    assert.match(src, /<form noValidate onSubmit=/, f);
  }
  assert.match(read("src/components/ui/ConfirmDialog.jsx"), /error && \(\s*<p role="alert"/);
});
