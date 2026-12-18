// Preservation guard for the answers already proved on staging (lane 03).
// Run from orac-backend/: node --test tests/guideBaseline.test.js
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

import { ARTICLES } from "../src/services/aiWorkflowKnowledge.js";
import { ROLE_ARTICLE_IDS } from "../src/services/guideRoleArticles.js";
import { GUIDE_MATRIX, askGuide, FEATURE_STATES } from "../src/services/guideFixtures.js";

// Hash of each proved article as it stood at base 97a1de4. If one is edited on
// purpose, bump its version and update the hash in the same commit.
const PROVED = {
  "find-client-enquiry": ["1.0", "cffbd148388d54fe"],
  "signed-paper-timesheet": ["1.0", "2ba6d616fed3abc3"],
  "sales-signed-crew-sheet": ["1.0", "1b92c21dc9593594"],
  "sales-timesheet-bulk-import": ["1.0", "a2eadcb1058aa051"],
  "timesheet-lifecycle": ["1.0", "053309d4fa8781b0"],
  "quote-lifecycle": ["1.1", "419e7fcc76ac9165"],
  "po-and-amendments": ["1.1", "f939cb34513aa138"],
  "invoicing": ["1.1", "f61014a17912217b"]
};

test("proved Sales, Management, Finance and timesheet articles are unchanged", () => {
  for (const [id, [version, hash]] of Object.entries(PROVED)) {
    const article = ARTICLES.find((item) => item.id === id);
    assert.ok(article, id);
    assert.equal(article.version, version, `${id} version`);
    assert.equal(crypto.createHash("sha256").update(JSON.stringify(article)).digest("hex").slice(0, 16), hash, `${id} content`);
  }
});

test("proved role questions still resolve to the same article in both feature states", () => {
  for (const entry of GUIDE_MATRIX.filter((item) => item.proved)) {
    for (const features of Object.values(FEATURE_STATES)) {
      const reply = askGuide(entry.role, entry.allowed[0], features);
      assert.equal(reply?.outcome, "answered", `${entry.role}: ${entry.allowed[0]}`);
      assert.equal(reply.articleIds[0], entry.allowed[1], `${entry.role}: ${entry.allowed[0]}`);
    }
  }
});

test("the Sales enquiry search and the Management and Finance commercial answers keep their article and link", () => {
  const enquiry = askGuide("Sales", "Where do I find an enquiry by its customer reference?");
  assert.equal(enquiry.articleIds[0], "find-client-enquiry");
  assert.deepEqual(enquiry.links.map((link) => link.path), ["/quotations"]);
  const approval = askGuide("Management", "How do I approve a quotation?");
  assert.equal(approval.articleIds[0], "quote-lifecycle");
  assert.deepEqual(approval.links.map((link) => link.path), ["/quotations"]);
  const handoff = askGuide("Finance", "What do I need before I can raise an invoice?");
  assert.equal(handoff.articleIds[0], "invoicing");
  assert.deepEqual(handoff.links.map((link) => link.path), ["/finance"]);
});

function hits(text, keyword) {
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`).test(text) ? keyword.length : 0;
}
function top(list, text) {
  return list
    .map((article) => ({ article, score: article.keywords.reduce((sum, keyword) => sum + hits(text, keyword), 0) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.article.id.localeCompare(b.article.id))[0]?.article.id ?? null;
}

test("new role articles do not take over any question built from an existing article's keywords", () => {
  const newIds = new Set(ROLE_ARTICLE_IDS);
  const existing = ARTICLES.filter((article) => !newIds.has(article.id));
  const taken = [];
  for (const article of existing) {
    for (const keyword of article.keywords) {
      for (const text of [keyword, `how do i ${keyword}`, `where do i find ${keyword}`]) {
        const before = top(existing, text);
        const after = top(ARTICLES, text);
        if (before !== after) taken.push(`${text} :: ${before} -> ${after}`);
      }
    }
  }
  assert.deepEqual(taken, []);
});
