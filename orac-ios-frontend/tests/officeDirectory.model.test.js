import test from "node:test";
import assert from "node:assert/strict";
import { asList, describeImport, importBody, isIsoDate, officesForRole } from "../src/features/office-directory/model.js";
import { createOfficeDirectoryApi } from "../src/features/office-directory/api.js";

test("offices are offered only for roles that have a current appointee", () => {
  const offices = [{ id: "a", name: "FICTIONAL A", recipient_roles: ["Finance"] }, { id: "b", name: "FICTIONAL B", recipient_roles: [] }];
  assert.deepEqual(officesForRole(offices, "Finance").map((o) => o.id), ["a"]);
  assert.deepEqual(officesForRole(null, "Finance"), []);
  assert.deepEqual(asList(undefined), []);
});
test("import helpers keep rows and token exactly as previewed", () => {
  assert.equal(describeImport({ create: 13, duplicate_existing: 0, duplicate_in_file: 0, invalid: 0 }), "13 to create");
  assert.match(describeImport({ create: 1, duplicate_existing: 2, invalid: 1 }), /2 already exist, 1 invalid/);
  assert.deepEqual(importBody([{ name: "x" }], "tok", ""), { rows: [{ name: "x" }], token: "tok", source_label: undefined });
  assert.ok(isIsoDate("2026-12-18") && !isIsoDate("18/12/2026"));
});
test("the api wrapper only uses the injected request helper", async () => {
  const seen = [];
  const api = createOfficeDirectoryApi(async (path, opts) => { seen.push([path, opts?.method || "GET"]); return {}; });
  await api.routingOffices(); await api.archiveOffice("off_1"); await api.updateEmployment("emp_1", { status: "ended" });
  assert.deepEqual(seen, [["/office-directory/routing-offices", "GET"], ["/admin/offices/off_1/archive", "POST"], ["/hr/employment/emp_1", "PATCH"]]);
});
