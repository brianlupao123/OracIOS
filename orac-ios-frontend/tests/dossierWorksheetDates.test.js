import assert from "node:assert/strict";
import test from "node:test";
import { worksheetInDateRange } from "../src/dossierWorksheetDates.js";

test("dossier worksheet dates use the current work date and include both endpoints", () => {
  const worksheet = { work_date: "2026-12-03", shift_date: "2026-10-01" };
  assert.equal(worksheetInDateRange(worksheet, "2026-12-03", "2026-12-03"), true);
  assert.equal(worksheetInDateRange(worksheet, "2026-10-01", "2026-10-31"), false);
});

test("older worksheet dates and one-sided filters remain usable", () => {
  assert.equal(worksheetInDateRange({ shift_date: "2026-11-12" }, "2026-11-12", ""), true);
  assert.equal(worksheetInDateRange({ date: "2026-11-12" }, "", "2026-11-12"), true);
  assert.equal(worksheetInDateRange({}, "", ""), true);
  assert.equal(worksheetInDateRange({}, "", "2026-11-12"), false);
});
