import test from "node:test";
import assert from "node:assert/strict";
test("Personal survey assignments can be reached independently of Team Inbox permissions", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync(new URL("../src/pages/InternalRequestsPage.jsx", import.meta.url), "utf8");
  // Still independent of Team Inbox permissions; shown only to staff who can be given a survey visit (the server's rule).
  assert.match(page, /surveysEnabled\(\) && SURVEY_ASSIGNEE_ROLES\.includes\(role\) && !inbox.loading && <SurveyAssignmentList/);
  assert.doesNotMatch(page, /INTERNAL_REQUEST_INBOX_ROLES\.includes\(role\) && !inbox\.loading && <SurveyAssignmentList/);
  assert.ok(page.indexOf("<SurveyAssignmentList") < page.indexOf('aria-label="Raise a request"'));
});
