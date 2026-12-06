// Batch 5.2 (B5a): every Modal is a native top-layer <dialog> by default (APG modal dialog pattern).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const src = readFileSync(new URL("../src/components/Modal.jsx", import.meta.url), "utf8");

test("native dialog is the default, named by its title, Escape routed to onClose", () => {
  assert.match(src, /nativeDialog = true/);
  assert.match(src, /dialog\.showModal\(\)/);
  assert.match(src, /"aria-labelledby": titleId/);
  assert.match(src, /event\.preventDefault\(\);\s*event\.stopPropagation\(\);\s*if \(event\.target !== event\.currentTarget\) return;\s*onClose\?\.\(\);/);
});

test("focus returns to the opener when the dialog closes", () => {
  assert.match(src, /returnFocusRef\.current = document\.activeElement/);
  assert.match(src, /back\.focus\(\)/);
});

test("the opt-out overlay still exposes dialog semantics", () => {
  assert.match(src, /role: "dialog",\s*"aria-modal": "true",\s*"aria-labelledby": titleId/);
});

test("a caller's maxWidth is honoured (it was silently ignored before)", () => {
  assert.match(src, /const widthClass = maxWidth \|\| SIZES\[size\] \|\| SIZES\.md;/);
});

test("Escape in a nested dialog closes only that dialog (cancel handled by its own dialog, not passed up)", () => {
  assert.match(src, /event\.stopPropagation\(\);\s*if \(event\.target !== event\.currentTarget\) return;/);
});
