/**
 * artisanDocumentController.js — HTTP handlers for Artisan Document Storage
 *
 * Routes:
 *   POST   /artisan/documents                       — register a document        (registerArtisanDocument)
 *   POST   /artisan/documents/:id/verify             — verify a document          (verifyArtisanDocument)
 *   POST   /artisan/documents/:id/reject             — reject a document          (verifyArtisanDocument)
 *   GET    /artisan/:technicianId/portfolio           — all docs for an artisan    (viewArtisanDocuments)
 *   GET    /artisan/:technicianId/compliance          — compliance status          (viewArtisanCompliance)
 *   GET    /artisan/documents/expiring                — expiring documents         (viewArtisanDocuments)
 *
 * Access (docsys patch 0003): every handler resolves the actor from the database (never from the request
 * body), refuses inactive or unknown users, and checks a named permission. Separation of duties: a
 * document cannot be verified or rejected by the user who uploaded it, nor by the worker it belongs to.
 */

import {
  registerDocument,
  verifyDocument,
  rejectDocument,
  getDocumentsForArtisan,
  checkComplianceStatus,
  getExpiringDocuments,
} from "../services/artisanDocumentService.js";
import { hasPermission } from "../permissions.js";

function getStoreAndDb(req) {
  const store = req.store || req.app?.locals?.store;
  const db = req.db || store?.db || req.app?.locals?.db;
  return { store, db };
}

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

// Resolve the signed-in actor from the users collection and require a permission.
function authorize(req, db, permission) {
  if (!req.user?.id) throw fail(401, "Authentication required.");
  const actor = (db?.users || []).find((user) => user.id === req.user.id) || null;
  if (!actor || !hasPermission(actor, permission)) throw fail(403, "You do not have access to artisan documents for this action.");
  return actor;
}

function requireSeparateReviewer(db, documentId, actor) {
  const doc = (db?.artisan_documents || []).find((item) => item.id === documentId);
  if (!doc) return; // the service raises its own not-found error
  if (doc.uploaded_by && doc.uploaded_by === actor.id) throw fail(403, "The user who uploaded a document cannot verify or reject it.");
  if (doc.technician_id && doc.technician_id === actor.id) throw fail(403, "A worker cannot verify or reject their own document.");
}

function send(res, err) {
  res.status(err.status || err.statusCode || 500).json({ ok: false, error: err.message });
}

export function postRegisterDocument(req, res) {
  try {
    const { store, db } = getStoreAndDb(req);
    const actor = authorize(req, db, "registerArtisanDocument");
    const doc = registerDocument({
      technicianId: req.body.technicianId,
      documentType: req.body.documentType,
      documentNumber: req.body.documentNumber,
      issueDate: req.body.issueDate,
      expiryDate: req.body.expiryDate,
      issuingAuthority: req.body.issuingAuthority,
      fileName: req.body.fileName || req.file?.originalname,
      fileSize: req.body.fileSize || req.file?.size,
      mimeType: req.body.mimeType || req.file?.mimetype,
      uploadedBy: actor.id,
      store,
      db,
    });
    res.status(201).json({ ok: true, document: doc });
  } catch (err) {
    send(res, err);
  }
}

export function postVerifyDocument(req, res) {
  try {
    const { store, db } = getStoreAndDb(req);
    const actor = authorize(req, db, "verifyArtisanDocument");
    requireSeparateReviewer(db, req.params.id, actor);
    const doc = verifyDocument({ documentId: req.params.id, verifiedBy: actor.id, store, db });
    res.json({ ok: true, document: doc });
  } catch (err) {
    send(res, err);
  }
}

export function postRejectDocument(req, res) {
  try {
    const { store, db } = getStoreAndDb(req);
    const actor = authorize(req, db, "verifyArtisanDocument");
    requireSeparateReviewer(db, req.params.id, actor);
    const doc = rejectDocument({ documentId: req.params.id, rejectedBy: actor.id, reason: req.body.reason, store, db });
    res.json({ ok: true, document: doc });
  } catch (err) {
    send(res, err);
  }
}

export function getPortfolio(req, res) {
  try {
    const { db } = getStoreAndDb(req);
    authorize(req, db, "viewArtisanDocuments");
    const portfolio = getDocumentsForArtisan({ technicianId: req.params.technicianId, db });
    res.json({ ok: true, portfolio });
  } catch (err) {
    send(res, err);
  }
}

export function getCompliance(req, res) {
  try {
    const { db } = getStoreAndDb(req);
    authorize(req, db, "viewArtisanCompliance");
    // checkComplianceStatus returns only type, label, issue and expiry date per requirement:
    // no document numbers, issuers or file metadata, so it is safe for the work-assignment roles.
    const status = checkComplianceStatus({ technicianId: req.params.technicianId, db });
    res.json({ ok: true, compliance: status });
  } catch (err) {
    send(res, err);
  }
}

export function getExpiring(req, res) {
  try {
    const { db } = getStoreAndDb(req);
    authorize(req, db, "viewArtisanDocuments");
    const parsed = req.query.days ? parseInt(req.query.days, 10) : 30;
    const days = Number.isFinite(parsed) && parsed > 0 && parsed <= 366 ? parsed : 30;
    const docs = getExpiringDocuments({ days, db });
    res.json({ ok: true, documents: docs, count: docs.length });
  } catch (err) {
    send(res, err);
  }
}
