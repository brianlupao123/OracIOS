// ORAC Guide: 12-role matrix, link authorisation and feature states (lane 03).
// Run from orac-backend/: node --test tests/guideRoles.test.js
import test from "node:test";
import assert from "node:assert/strict";

import { ARTICLES, authorizeDestination, articlesForRole } from "../src/services/aiWorkflowKnowledge.js";
import { GUIDE_FEATURE_DESTINATIONS, GUIDE_EXEMPT_PATHS, GUIDE_FEATURES, authorizeGuideDestination, guideFeatureEnabled, setGuideFeatureResolver, withGuideFeatures } from "../src/services/guideDestinations.js";
import { GUIDE_MATRIX, FEATURE_STATES, askGuide, fixtureActor, matrixRows } from "../src/services/guideFixtures.js";

const ALL_12 = ["Admin", "Management", "Sales", "Operations", "Technician", "Supervisor", "Finance", "Client Viewer", "Human Resources", "Procurement & Stores", "Fleet & Facilities", "HSE & Quality"];

// Paths each role may be linked to when every feature is ON. Mirrors
// orac-ios-frontend/src/accessPolicy.js (tests/oracGuideRoutes.test.js asserts the
// same table against the real frontend). Change both together.
const SPECIALIST_PATHS = {
  "Human Resources": ["/", "/artisans", "/operational-data", "/documents"],
  "Procurement & Stores": ["/", "/procurement", "/operational-data", "/documents"],
  "Fleet & Facilities": ["/", "/fleet", "/operational-data", "/documents"],
  "HSE & Quality": ["/", "/hse", "/operational-data", "/documents"]
};
const CORE_PATHS = {
  Admin: ["/", "/quotations", "/finance", "/internal-requests", "/worksheets", "/kiosk", "/inventory", "/reports", "/job-cards", "/operational-data", "/documents", "/contracts", "/admin", "/procurement", "/fleet", "/hse", "/artisans"],
  Management: ["/", "/quotations", "/internal-requests", "/worksheets", "/kiosk", "/inventory", "/reports", "/job-cards", "/operational-data", "/documents", "/contracts", "/admin", "/procurement", "/fleet", "/hse", "/artisans"],
  Sales: ["/", "/service-requests", "/quotations", "/internal-requests", "/worksheets", "/reports", "/job-cards", "/operational-data", "/documents"],
  Operations: ["/", "/service-requests", "/internal-requests", "/worksheets", "/kiosk", "/inventory", "/reports", "/job-cards", "/operational-data", "/documents", "/contracts", "/admin", "/procurement", "/fleet", "/hse", "/artisans"],
  Technician: ["/", "/internal-requests", "/worksheets", "/job-cards", "/operational-data", "/documents", "/hse", "/artisans"],
  Supervisor: ["/", "/internal-requests", "/worksheets", "/kiosk", "/reports", "/job-cards", "/operational-data", "/documents", "/fleet", "/hse", "/artisans"],
  Finance: ["/", "/finance", "/internal-requests", "/reports", "/operational-data", "/documents", "/procurement", "/fleet"],
  "Client Viewer": ["/", "/portal", "/documents", "/contracts"]
};
const PERMITTED = { ...CORE_PATHS, ...SPECIALIST_PATHS };

const pathsOf = (reply) => (reply?.links || []).map((link) => link.path);

test("the matrix covers all 12 roles exactly once", () => {
  assert.deepEqual(GUIDE_MATRIX.map((entry) => entry.role).sort(), [...ALL_12].sort());
});

for (const entry of GUIDE_MATRIX) {
  test(`${entry.role}: allowed question is answered from the role's own article`, () => {
    for (const [question, articleId] of [entry.allowed, ...(entry.extra || [])]) {
      for (const features of Object.values(FEATURE_STATES)) {
        const reply = askGuide(entry.role, question, features);
        assert.equal(reply?.outcome, "answered", `${entry.role}: ${question}`);
        assert.equal(reply.label, "Workflow guidance");
        assert.equal(reply.articleIds[0], articleId, `${entry.role}: ${question}`);
        assert.ok(articlesForRole(entry.role).some((article) => article.id === articleId));
      }
    }
  });

  test(`${entry.role}: refused question is declined with no guidance article`, () => {
    for (const features of Object.values(FEATURE_STATES)) {
      const reply = askGuide(entry.role, entry.refused, features);
      assert.equal(reply?.outcome, "declined", `${entry.role}: ${entry.refused}`);
      assert.equal(reply.label, "Declined");
      assert.deepEqual(reply.articleIds, []);
    }
  });
}

test("every link in every answer is permitted for that role in that feature state", () => {
  for (const row of matrixRows()) {
    const allowed = new Set(PERMITTED[row.role]);
    for (const path of row.links) {
      assert.ok(allowed.has(path), `${row.role} was offered ${path} (${row.features}): ${row.question}`);
      assert.ok(!GUIDE_EXEMPT_PATHS.includes(path), `exempt path linked: ${path}`);
    }
    if (row.features === "allOff") {
      for (const dest of Object.values(GUIDE_FEATURE_DESTINATIONS)) assert.ok(!row.links.includes(dest.path), `${row.role} offered ${dest.path} with features off`);
    }
  }
});

test("specialist links appear only with the feature on, and the off-state says why", () => {
  for (const entry of GUIDE_MATRIX.filter((item) => item.feature)) {
    const on = askGuide(entry.role, entry.allowed[0], FEATURE_STATES.allOn);
    const off = askGuide(entry.role, entry.allowed[0], FEATURE_STATES.allOff);
    assert.ok(pathsOf(on).includes(entry.featurePath), `${entry.role} on`);
    assert.ok(!pathsOf(off).includes(entry.featurePath), `${entry.role} off`);
    assert.match(off.message, /Screen availability: ORAC could not confirm/);
    assert.doesNotMatch(on.message, /Screen availability/);
    // each feature flag alone gates only its own screen
    const only = Object.fromEntries(GUIDE_FEATURES.map((key) => [key, key === entry.feature]));
    assert.ok(pathsOf(askGuide(entry.role, entry.allowed[0], only)).includes(entry.featurePath));
    const others = Object.fromEntries(GUIDE_FEATURES.map((key) => [key, key !== entry.feature]));
    assert.ok(!pathsOf(askGuide(entry.role, entry.allowed[0], others)).includes(entry.featurePath));
  }
});

test("feature resolver is closed by default and fails closed on error or non-true values", () => {
  setGuideFeatureResolver(undefined);
  for (const key of GUIDE_FEATURES) assert.equal(guideFeatureEnabled(key), false);
  assert.equal(guideFeatureEnabled("not-a-feature"), false);
  setGuideFeatureResolver(() => { throw new Error("flag store down"); });
  assert.equal(guideFeatureEnabled("procurement"), false);
  setGuideFeatureResolver(() => "true");
  assert.equal(guideFeatureEnabled("procurement"), false);
  setGuideFeatureResolver(() => true);
  assert.equal(guideFeatureEnabled("procurement"), true);
  setGuideFeatureResolver(undefined);
});

test("feature destinations are role-gated: wrong role or inactive actor gets no link", () => {
  withGuideFeatures(FEATURE_STATES.allOn, () => {
    assert.equal(authorizeDestination(fixtureActor("Technician"), "procurement"), null);
    assert.equal(authorizeDestination(fixtureActor("Human Resources"), "fleet"), null);
    assert.equal(authorizeDestination(fixtureActor("Client Viewer"), "hse"), null);
    assert.equal(authorizeDestination({ ...fixtureActor("HSE & Quality"), is_active: false }, "hse"), null);
    assert.equal(authorizeDestination(fixtureActor("HSE & Quality"), "finance"), null);
    assert.equal(authorizeGuideDestination(fixtureActor("HSE & Quality"), "__proto__"), null);
    assert.deepEqual(authorizeDestination(fixtureActor("HSE & Quality"), "hse"), { id: "hse", path: "/hse", label: "HSE Compliance" });
  });
});

test("every destination named by a role article resolves for that role or the answer says so", () => {
  for (const article of ARTICLES) {
    for (const [role, part] of Object.entries(article.roleParts)) {
      withGuideFeatures(FEATURE_STATES.allOn, () => {
        const link = authorizeDestination(fixtureActor(role), part.link);
        if (link) assert.ok(PERMITTED[role].includes(link.path), `${article.id}/${role} -> ${link.path}`);
      });
      if (article.feature) assert.equal(authorizeDestination(fixtureActor(role), part.link), null, `${article.id}/${role} must not link with features off`);
    }
  }
});

test("unsupported operations carry an explicit coverage note in the answer", () => {
  const hse = askGuide("HSE & Quality", "How do I record a PPE check before dispatch?");
  assert.match(hse.message, /Not covered by this guide:/);
  assert.match(hse.message, /PPE check before dispatch/);
  assert.match(hse.message, /no verified steps/);
  const ps = askGuide("Procurement & Stores", "The goods arrived. How do I record them?");
  assert.match(ps.message, /Not covered by this guide:/);
  for (const article of ARTICLES.filter((item) => item.feature)) assert.ok(article.coverage?.length, `${article.id} needs a coverage note`);
});

test("specialist roles cannot make the Guide act, and attendance and imports are never linked", () => {
  for (const [role, question] of [["Procurement & Stores", "Approve the purchase request"], ["Fleet & Facilities", "Delete the vehicle"], ["HSE & Quality", "Please mark the corrective action complete"], ["Human Resources", "Create the induction record for me"]]) {
    const reply = askGuide(role, question, FEATURE_STATES.allOn);
    assert.equal(reply.outcome, "declined", question);
    assert.match(reply.message, /I cannot do that for you/);
  }
  const clock = askGuide("Technician", "How do I clock in?", FEATURE_STATES.allOn);
  assert.ok(!pathsOf(clock).includes("/attendance"));
  for (const path of GUIDE_EXEMPT_PATHS) assert.ok(!matrixRows().some((row) => row.links.includes(path)));
});

test("record lookups stay non-confirming for the specialist roles", () => {
  for (const role of ["Human Resources", "Fleet & Facilities"]) {
    const reply = askGuide(role, "Is ABC-1234 on the register?", FEATURE_STATES.allOn);
    assert.equal(reply.outcome, "declined");
    assert.match(reply.message, /cannot confirm whether any exist/);
  }
});

test("answering is read-only and deterministic", () => {
  const actor = fixtureActor("Fleet & Facilities");
  const before = JSON.stringify(actor);
  const first = askGuide("Fleet & Facilities", "Is this vehicle already on the register?", FEATURE_STATES.allOn);
  const second = askGuide("Fleet & Facilities", "Is this vehicle already on the register?", FEATURE_STATES.allOn);
  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(actor), before);
});
