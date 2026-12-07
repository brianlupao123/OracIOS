import { roles } from "../permissions.js";
import { generateControlledPdf } from "../pdfGenerator.js";
import {
  buildClientStatementData,
  shapeClientStatementForClient,
  buildClientStatementPdfModel,
  buildPaymentReceiptData,
  shapePaymentReceiptForClient,
  buildPaymentReceiptPdfModel,
  buildCreditNoteData,
  shapeCreditNoteForClient,
  buildCreditNotePdfModel
} from "../financeSettlementDocuments.js";

const SETTLEMENT_DOC_ROLES = [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE, roles.CLIENT_VIEWER];

function getActor(req) {
  return req.user?.id ? (req.db.users || []).find((u) => u.id === req.user.id) : null;
}

function deny(res, message) {
  return res.status(403).json({ success: false, message });
}

function assertRole(req, res, allowedRoles, message) {
  const actor = getActor(req);
  if (!actor?.is_active || !allowedRoles.includes(actor.role)) {
    deny(res, message);
    return null;
  }
  if (actor.role === roles.CLIENT_VIEWER && !actor.client_id) {
    deny(res, "Client Viewer is not linked to a client account.");
    return null;
  }
  return actor;
}

function assertClientScope(actor, res, client, missingClientMessage) {
  if (actor.role !== roles.CLIENT_VIEWER) return true;
  if (!client || client.id !== actor.client_id) {
    deny(res, missingClientMessage);
    return false;
  }
  return true;
}

function sendPdf(res, model) {
  return res.type("application/pdf").send(generateControlledPdf(model));
}

// ===========================================================================
// D11. Client Statement of Account
// ===========================================================================
function resolveAndAuthorizeClientStatement(req, res) {
  const actor = assertRole(req, res, SETTLEMENT_DOC_ROLES, "Role cannot view client statements.");
  if (!actor) return null;

  // Enforce tenant boundary before entity lookup so Client Viewer cannot probe client IDs.
  if (actor.role === roles.CLIENT_VIEWER && req.params.id !== actor.client_id) {
    deny(res, "Client Viewer cannot access another client's statement.");
    return null;
  }

  const doc = buildClientStatementData(req.db, req.params.id);
  if (!doc) {
    if (actor.role === roles.CLIENT_VIEWER) {
      deny(res, "Client Viewer cannot access this statement.");
      return null;
    }
    res.status(404).json({ success: false, message: "Client not found." });
    return null;
  }
  return { actor, doc };
}

export function getClientStatementDocument(req, res) {
  const resolved = resolveAndAuthorizeClientStatement(req, res);
  if (!resolved) return;
  if (resolved.actor.role === roles.CLIENT_VIEWER) {
    return res.json({ success: true, data: shapeClientStatementForClient(resolved.doc) });
  }
  return res.json({ success: true, data: resolved.doc });
}

export function getClientStatementPdf(req, res) {
  const resolved = resolveAndAuthorizeClientStatement(req, res);
  if (!resolved) return;
  return sendPdf(res, buildClientStatementPdfModel(resolved.doc));
}

// ===========================================================================
// D12. Remittance / Payment Receipt Advice
// ===========================================================================
function resolveAndAuthorizePaymentReceipt(req, res) {
  const actor = assertRole(req, res, SETTLEMENT_DOC_ROLES, "Role cannot view payment receipt documents.");
  if (!actor) return null;

  const doc = buildPaymentReceiptData(req.db, req.params.id);
  if (!doc) {
    if (actor.role === roles.CLIENT_VIEWER) {
      deny(res, "Client Viewer cannot access another client's payment receipts.");
      return null;
    }
    res.status(404).json({ success: false, message: "Payment receipt not found." });
    return null;
  }

  if (!assertClientScope(actor, res, doc.client, "Client Viewer cannot access another client's payment receipts.")) {
    return null;
  }
  return { actor, doc };
}

export function getPaymentReceiptDocument(req, res) {
  const resolved = resolveAndAuthorizePaymentReceipt(req, res);
  if (!resolved) return;
  if (resolved.actor.role === roles.CLIENT_VIEWER) {
    return res.json({ success: true, data: shapePaymentReceiptForClient(resolved.doc) });
  }
  return res.json({ success: true, data: resolved.doc });
}

export function getPaymentReceiptPdf(req, res) {
  const resolved = resolveAndAuthorizePaymentReceipt(req, res);
  if (!resolved) return;
  return sendPdf(res, buildPaymentReceiptPdfModel(resolved.doc, {
    clientSafe: resolved.actor.role === roles.CLIENT_VIEWER
  }));
}

// ===========================================================================
// D13. Credit Note Document
// ===========================================================================
function resolveAndAuthorizeCreditNote(req, res) {
  const actor = assertRole(req, res, SETTLEMENT_DOC_ROLES, "Role cannot view credit note documents.");
  if (!actor) return null;

  const doc = buildCreditNoteData(req.db, req.params.id);
  if (!doc) {
    if (actor.role === roles.CLIENT_VIEWER) {
      deny(res, "Client Viewer cannot access another client's credit notes.");
      return null;
    }
    res.status(404).json({ success: false, message: "Credit note not found." });
    return null;
  }

  if (!assertClientScope(actor, res, doc.client, "Client Viewer cannot access another client's credit notes.")) {
    return null;
  }
  if (actor.role === roles.CLIENT_VIEWER && !doc.is_issued) {
    res.status(409).json({ success: false, message: "Client Viewer cannot access an unissued credit note." });
    return null;
  }
  return { actor, doc };
}

export function getCreditNoteDocument(req, res) {
  const resolved = resolveAndAuthorizeCreditNote(req, res);
  if (!resolved) return;
  if (resolved.actor.role === roles.CLIENT_VIEWER) {
    return res.json({ success: true, data: shapeCreditNoteForClient(resolved.doc) });
  }
  return res.json({ success: true, data: resolved.doc });
}

export function getCreditNotePdf(req, res) {
  const resolved = resolveAndAuthorizeCreditNote(req, res);
  if (!resolved) return;
  return sendPdf(res, buildCreditNotePdfModel(resolved.doc, {
    clientSafe: resolved.actor.role === roles.CLIENT_VIEWER
  }));
}
