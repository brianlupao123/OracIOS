import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Source check: every <label> on the operational forms either names its control with
// htmlFor and a matching id in the same file, or wraps the control. Labels that do
// neither are announced by screen readers as unrelated text.
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/pages");
const FILES = ["InventoryPage.jsx", "ProcurementPage.jsx", "FleetManagementPage.jsx", "HseCompliancePage.jsx", "ArtisanVaultPage.jsx"];

for (const file of FILES) {
  test(`${file}: every label is tied to a control`, () => {
    const src = fs.readFileSync(path.join(dir, file), "utf8");
    const ids = new Set([...src.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    const problems = [];
    for (const m of src.matchAll(/<label\b([^>]*)>([\s\S]*?)<\/label>/g)) {
      const attrs = m[1];
      const wraps = /<(input|select|textarea|Input|Select|Textarea)\b/.test(m[2]);
      const target = attrs.match(/htmlFor="([^"]+)"/)?.[1];
      if (wraps) continue;
      if (!target) problems.push(`no htmlFor: ${m[2].replace(/<[^>]+>/g, "").trim().slice(0, 40)}`);
      else if (!ids.has(target)) problems.push(`htmlFor="${target}" has no matching id`);
    }
    assert.deepEqual(problems, []);
  });
  test(`${file}: ids are unique`, () => {
    const src = fs.readFileSync(path.join(dir, file), "utf8");
    // <Field id="x"> passes the id to its label; only the control carries the DOM id.
    const all = [...src.replace(/<Field\b[^>]*>/g, "").matchAll(/\bid="([^"{]+)"/g)].map((m) => m[1]);
    const dup = all.filter((x, i) => all.indexOf(x) !== i);
    assert.deepEqual([...new Set(dup)], []);
  });
}
