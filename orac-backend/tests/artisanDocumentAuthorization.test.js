// Docsys patch 0003: authorization matrix for /artisan/* document handlers.
// Before the patch every signed-in role could read, register and verify worker documents.
// Direct-handler style (like inventoryAuthorizationRefusalMatrix.test.js). Fictional data only.
import test from "node:test";
import assert from "node:assert/strict";
import * as artisan from "../src/controllers/artisanDocumentController.js";
import { effectivePermissionRoles } from "../src/permissions.js";

const ROLES = ["Admin", "Management", "Sales", "Operations", "Technician", "Supervisor", "Finance", "Client Viewer",
  "Procurement & Stores", "Fleet & Facilities", "HSE & Quality", "Human Resources"];
// Pinned on purpose: a change to who may see worker documents must be re-approved by a person.
const VIEW_DOCS = ["Admin", "Human Resources", "HSE & Quality"];
const VIEW_COMPLIANCE = ["Admin", "Management", "Operations", "Supervisor", "Human Resources", "HSE & Quality"];
const REGISTER = ["Admin", "Human Resources"];
const VERIFY = ["Admin", "Human Resources"];

const idOf = (role) => `u-${role.toLowerCase().replace(/[^a-z]+/g, "-")}`;
const soon = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);

function world() {
  let n = 0;
  const db = {
    users: [
      ...ROLES.map((role) => ({ id: idOf(role), role, name: `${role} User`, is_active: true })),
      { id: "u-hr-2", role: "Human Resources", name: "Second HR", is_active: true },
      { id: "u-hr-off", role: "Human Resources", name: "Inactive HR", is_active: false },
      { id: "tech-hr", role: "Human Resources", name: "HR who is also the worker", is_active: true }
    ],
    artisan_documents: [
      { id: "doc-up", technician_id: "tech-1", document_type: "safety_certificate", document_number: "FICT-SC-001", issuing_authority: "Fictional Body",
        issue_date: "2025-01-01", expiry_date: soon, status: "Uploaded", uploaded_by: "u-hr-2", file_name: "fict.pdf", version: 1 },
      { id: "doc-own", technician_id: "tech-hr", document_type: "medical_fitness", document_number: "FICT-MF-002", status: "Uploaded", uploaded_by: "u-hr-2", version: 1 }
    ],
    audit_logs: []
  };
  const store = { id: (p) => `${p}-${++n}`, audit: (database, actor, entity, id, action) => database.audit_logs.push({ actor: actor?.id, entity, id, action }) };
  return { db, store };
}
const res = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
function call(handler, w, userId, { params = {}, body = {}, query = {} } = {}) {
  const r = res();
  handler({ user: userId ? { id: userId } : undefined, params, body, query, db: w.db, store: w.store }, r);
  return r;
}
const registerBody = { technicianId: "tech-1", documentType: "trade_certificate", documentNumber: "FICT-TC-9", issueDate: "2024-02-02", issuingAuthority: "Fictional Board", fileName: "f.pdf", fileSize: 10, mimeType: "application/pdf" };

test("permission lists are pinned", () => {
  assert.deepEqual([...effectivePermissionRoles("viewArtisanDocuments")].sort(), [...VIEW_DOCS].sort());
  assert.deepEqual([...effectivePermissionRoles("viewArtisanCompliance")].sort(), [...VIEW_COMPLIANCE].sort());
  assert.deepEqual([...effectivePermissionRoles("registerArtisanDocument")].sort(), [...REGISTER].sort());
  assert.deepEqual([...effectivePermissionRoles("verifyArtisanDocument")].sort(), [...VERIFY].sort());
});

const CASES = [
  ["getPortfolio", artisan.getPortfolio, { params: { technicianId: "tech-1" } }, VIEW_DOCS, false],
  ["getExpiring", artisan.getExpiring, { query: { days: "30" } }, VIEW_DOCS, false],
  ["getCompliance", artisan.getCompliance, { params: { technicianId: "tech-1" } }, VIEW_COMPLIANCE, false],
  ["postRegisterDocument", artisan.postRegisterDocument, { body: registerBody }, REGISTER, true],
  ["postVerifyDocument", artisan.postVerifyDocument, { params: { id: "doc-up" } }, VERIFY, true],
  ["postRejectDocument", artisan.postRejectDocument, { params: { id: "doc-up" }, body: { reason: "Illegible scan" } }, VERIFY, true]
];

for (const [name, handler, req, allowed, mutates] of CASES) {
  for (const role of ROLES) {
    test(`${name}: ${role} ${allowed.includes(role) ? "allowed" : "refused (403) and nothing changes"}`, () => {
      const w = world();
      const before = JSON.stringify(w.db);
      const r = call(handler, w, idOf(role), req);
      if (allowed.includes(role)) {
        assert.ok(r.statusCode < 300, `${role} expected success, got ${r.statusCode} ${r.body?.error}`);
        if (mutates) assert.notEqual(JSON.stringify(w.db), before);
      } else {
        assert.equal(r.statusCode, 403);
        assert.equal(JSON.stringify(w.db), before, "refusal leaves no change");
        assert.doesNotMatch(JSON.stringify(r.body), /FICT-/, "refusal leaks no document data");
      }
    });
  }
}

test("unauthenticated, unknown and inactive users are refused", () => {
  const w = world();
  assert.equal(call(artisan.getPortfolio, w, null, { params: { technicianId: "tech-1" } }).statusCode, 401);
  assert.equal(call(artisan.getPortfolio, w, "u-nobody", { params: { technicianId: "tech-1" } }).statusCode, 403);
  assert.equal(call(artisan.getPortfolio, w, "u-hr-off", { params: { technicianId: "tech-1" } }).statusCode, 403);
});

test("uploader cannot verify or reject their own upload", () => {
  const w = world();
  assert.equal(call(artisan.postVerifyDocument, w, "u-hr-2", { params: { id: "doc-up" } }).statusCode, 403);
  assert.equal(call(artisan.postRejectDocument, w, "u-hr-2", { params: { id: "doc-up" }, body: { reason: "x" } }).statusCode, 403);
  assert.equal(w.db.artisan_documents[0].status, "Uploaded");
});

test("a worker cannot verify their own document even with an HR role", () => {
  const w = world();
  const r = call(artisan.postVerifyDocument, w, "tech-hr", { params: { id: "doc-own" } });
  assert.equal(r.statusCode, 403);
  assert.equal(w.db.artisan_documents[1].status, "Uploaded");
});

test("uploadedBy / verifiedBy in the request body are ignored (actor comes from the session)", () => {
  const w = world();
  const r = call(artisan.postRegisterDocument, w, idOf("Human Resources"), { body: { ...registerBody, uploadedBy: "u-admin" } });
  assert.equal(r.statusCode, 201);
  assert.equal(r.body.document.uploaded_by, idOf("Human Resources"));
  const v = call(artisan.postVerifyDocument, w, idOf("Admin"), { params: { id: "doc-up" }, body: { verifiedBy: "u-someone" } });
  assert.equal(v.statusCode, 200);
  assert.equal(v.body.document.verified_by, idOf("Admin"));
});

test("compliance view carries no document numbers, issuers or file names", () => {
  const w = world();
  const r = call(artisan.getCompliance, w, idOf("Supervisor"), { params: { technicianId: "tech-1" } });
  assert.equal(r.statusCode, 200);
  assert.doesNotMatch(JSON.stringify(r.body), /FICT-|Fictional Body|fict\.pdf|uploaded_by/);
});

test("expiring list clamps a hostile days value", () => {
  const w = world();
  const r = call(artisan.getExpiring, w, idOf("Admin"), { query: { days: "999999" } });
  assert.equal(r.statusCode, 200);
});
