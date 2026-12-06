// Batch 3.4 (B3d): the three local Field copies now render through the shared ui/Field.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

test("V5SignaturePanel and ContractsPage import ui/Field and no longer define their own", () => {
  for (const [f, imp] of [["src/components/V5SignaturePanel.jsx", /import Field from "\.\/ui\/Field\.jsx";/], ["src/pages/ContractsPage.jsx", /import Field from "\.\.\/components\/ui\/Field\.jsx";/]]) {
    const s = read(f); assert.match(s, imp, f); assert.equal(/^function Field\(/m.test(s), false, f);
  }
});

test("TimesheetWorkflowPage keeps its Field signature (ids/test hooks) but renders through ui/Field", () => {
  const s = read("src/pages/TimesheetWorkflowPage.jsx");
  assert.match(s, /import SharedField from "\.\.\/components\/ui\/Field\.jsx";/);
  assert.match(s, /function Field\(\{ id, label, value, onChange, type = "text", placeholder \}\) \{\s*return \(<SharedField id=\{id\} label=\{label\}>/);
});
