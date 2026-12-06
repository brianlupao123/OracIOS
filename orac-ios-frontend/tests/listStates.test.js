// Batch 4.4 (B4f): a failed load is never shown as empty; failure offers Try again; empty offers a step only to roles that can act.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { listState } from "../src/lib/listState.js";
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

test("listState separates loading, failure, empty and ready", () => {
  assert.equal(listState({ loading: true, error: "x", count: 0 }), "loading");
  assert.equal(listState({ loading: false, error: "Network down", count: 0 }), "failure");
  assert.equal(listState({ loading: false, error: "", count: 0 }), "empty");
  assert.equal(listState({ loading: false, error: "", count: 2 }), "ready");
});

test("daily time sheets and contractor logs render failure with a retry and empty only when empty", () => {
  for (const f of ["src/pages/DailyTimesheetPage.jsx", "src/pages/ContractorLogPage.jsx"]) {
    const s = read(f);
    assert.match(s, /=== "failure" && \(/, f);
    assert.match(s, /<Button variant="secondary" onClick=\{load\}>Try again<\/Button>/, f);
    assert.match(s, /=== "empty" && \(/, f);
    assert.equal(/!loading && items\.length === 0/.test(s), false, f);
  }
  assert.match(read("src/pages/DailyTimesheetPage.jsx"), /\{canPaperEntry && <p[^>]*>Use Add Timesheet \(Paper Entry\) to record a signed paper sheet<\/p>\}/);
});
