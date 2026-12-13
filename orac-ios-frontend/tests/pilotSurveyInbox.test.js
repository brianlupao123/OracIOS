import test from "node:test";
import assert from "node:assert/strict";
test("Personal survey assignments can be reached independently of Team Inbox permissions", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync(new URL("../src/pages/InternalRequestsPage.jsx", import.meta.url), "utf8");
  assert.match(page, /surveysEnabled\(\) && !inbox.loading && <SurveyAssignmentList/);
  assert.ok(page.indexOf("<SurveyAssignmentList") < page.indexOf('aria-label="Raise a request"'));
});
