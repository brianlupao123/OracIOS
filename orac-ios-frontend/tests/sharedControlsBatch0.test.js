// Batch 0: SearchableSelect loading / unavailable value / footer action, Field summary mode.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

// Node cannot import .jsx directly: bundle each component once (react stays external) into a temp folder.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orac-b0-"));
async function load(rel, name) {
  const out = path.join(tmp, `${name}.mjs`);
  await build({ entryPoints: [fileURLToPath(new URL(rel, import.meta.url))], outfile: out, bundle: true, format: "esm", platform: "node", jsx: "automatic", external: ["react", "react/jsx-runtime"], logLevel: "silent", absWorkingDir: process.cwd() });
  const copy = path.join(process.cwd(), `.b0-${name}.mjs`); fs.copyFileSync(out, copy);
  try { return (await import(pathToFileURL(copy).href + "?t=" + Date.now())).default; } finally { fs.rmSync(copy, { force: true }); }
}
const SearchableSelect = await load("../src/components/SearchableSelect.jsx", "ss");
const Field = await load("../src/components/ui/Field.jsx", "field");

const options = [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }];
const h = (props) => renderToStaticMarkup(React.createElement(SearchableSelect, { options, onChange() {}, id: "x", ...props }));

test("a listed value shows its label (unchanged behaviour)", () => {
  assert.match(h({ value: "a" }), />Alpha</);
  assert.match(h({ value: "" }), />Search\.\.\.</);
});

test("a saved value missing from the options is not shown as empty", () => {
  const html = h({ value: "gone" });
  assert.match(html, /Saved value \(no longer available\)/);
  assert.match(h({ value: "gone", unavailableLabel: "Retired Roller (inactive)" }), /Retired Roller \(inactive\)/);
});

test("loading disables the control and says so, and never reports the value as unavailable", () => {
  const html = h({ value: "gone", loading: true });
  assert.match(html, /Loading…/); assert.match(html, /disabled=""/); assert.match(html, /aria-busy="true"/);
  assert.doesNotMatch(html, /no longer available/);
});

test("footer action is wired to close, return focus, then call onSelect", () => {
  const src = fs.readFileSync(new URL("../src/components/SearchableSelect.jsx", import.meta.url), "utf8");
  assert.match(src, /footer\.label/);
  assert.match(src, /close\(true\);\s*footer\.onSelect\?\.\(\)/);
});

test("Field keeps role=alert by default and drops it in summary mode; error stays linked", () => {
  const mk = (summary) => renderToStaticMarkup(React.createElement(Field, { id: "f", label: "Name", error: "Enter a name", summary }, React.createElement("input", { id: "f" })));
  assert.match(mk(false), /role="alert"/);
  const s = mk(true); assert.doesNotMatch(s, /role="alert"/); assert.match(s, /id="f-error"/); assert.match(s, /aria-describedby="f-error"/); assert.match(s, /aria-invalid="true"/);
});
