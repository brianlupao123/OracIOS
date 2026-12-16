import { roles } from "../permissions.js";
import { generateControlledPdf } from "../pdfGenerator.js";
import { protectPdf } from "../pdfEncryption.js";
import { CLIENT_VISIBLE_QUOTE_STATUSES } from "./coreController.js";
import {
  buildInvoiceReadinessPackData,
  buildInvoiceReadinessPackPdfModel,
  buildInvoicePreviewData,
  buildInvoicePreviewPdfModel,
  buildOrderAcknowledgmentData,
  buildOrderAcknowledgmentPdfModel,
  shapeOrderAckForClient,
  buildDeliveryNoteData,
  buildDeliveryNotePdfModel,
  shapeDeliveryNoteForClient,
  buildFinanceSchedulePdfModel
} from "../wave2Documents.js";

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

function assertClientScope(actor, res, client) {
  if (actor.role !== roles.CLIENT_VIEWER) return true;
  if (!client || client.id !== actor.client_id) {
    deny(res, "Client Viewer cannot access another client's documents.");
    return false;
  }
  return true;
}

function supervisorAssignedToDispatch(db, actor, dispatchId) {
  if (!dispatchId) return false;
  const job = (db.dispatch_cards || []).find((d) => d.id === dispatchId);
  if (!job) return false;
  return job.assigned_supervisor_id === actor.id ||
    job.supervisor_id === actor.id ||
    (db.field_worksheets || []).some((w) => w.dispatch_card_id === job.id && w.supervisor_id === actor.id);
}

function sendPdf(req, res, model) {
  let pdf = generateControlledPdf(model);
  const password = String(req.query?.password || "").trim();
  if (password) {
    pdf = protectPdf(pdf, { userPassword: password, ownerPassword: password });
  }
  res.type("application/pdf").send(pdf);
}

// ===========================================================================
// 1. Finance Invoice Readiness Pack (Admin, Management, Finance only)
// ===========================================================================
const READINESS_PACK_ROLES = [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE];

export function getInvoiceReadinessPackDocument(req, res) {
  if (!assertRole(req, res, READINESS_PACK_ROLES, "Role cannot view Finance invoice readiness packs.")) return;
  const pack = buildInvoiceReadinessPackData(req.db, req.params.id);
  if (!pack) return res.status(404).json({ success: false, message: "Order or readiness pack not found." });
  return res.json({ success: true, data: pack });
}

export function getInvoiceReadinessPackPdf(req, res) {
  if (!assertRole(req, res, READINESS_PACK_ROLES, "Role cannot view Finance invoice readiness packs.")) return;
  const pack = buildInvoiceReadinessPackData(req.db, req.params.id);
  if (!pack) return res.status(404).json({ success: false, message: "Order or readiness pack not found." });
  return sendPdf(req, res, buildInvoiceReadinessPackPdfModel(pack));
}

// ===========================================================================
// 2. Controlled Invoice Preview (Draft / Preview / Issued)
// ===========================================================================
const INVOICE_PREVIEW_ROLES = [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE, roles.CLIENT_VIEWER];

function resolveAndAuthorizeInvoicePreview(req, res) {
  const actor = assertRole(req, res, INVOICE_PREVIEW_ROLES, "Role cannot view invoice preview documents.");
  if (!actor) return null;
  const preview = buildInvoicePreviewData(req.db, req.params.id);
  if (!preview) {
    if (actor.role === roles.CLIENT_VIEWER) {
      deny(res, "Client Viewer cannot access another client's or unissued invoice preview.");
      return null;
    }
    res.status(404).json({ success: false, message: "Invoice or preview order not found." });
    return null;
  }
  if (!assertClientScope(actor, res, preview.client)) return null;
  if (actor.role === roles.CLIENT_VIEWER && (preview.mode !== "invoice" || preview.is_preview)) {
    deny(res, "Client Viewer cannot view draft or unissued invoice previews.");
    return null;
  }
  return { actor, preview };
}

export function getInvoicePreviewDocument(req, res) {
  const resolved = resolveAndAuthorizeInvoicePreview(req, res);
  if (!resolved) return;
  if (resolved.actor.role === roles.CLIENT_VIEWER) {
    const p = resolved.preview;
    return res.json({
      success: true,
      data: {
        mode: p.mode,
        is_preview: p.is_preview,
        document_number: p.document_number,
        status: p.status,
        currency: p.currency,
        issue_date: p.issue_date,
        due_date: p.due_date,
        client: p.client,
        quote: p.quote ? { id: p.quote.id, quote_number: p.quote.quote_number, revision_number: p.quote.revision_number } : null,
        po: p.po ? { id: p.po.id, po_reference: p.po.po_reference } : null,
        billing_site: p.billing_site,
        lines: (p.lines || []).map((l) => ({
          description: l.description,
          unit_of_measure: l.unit_of_measure,
          quantity: l.quantity,
          unit_price: l.unit_price,
          discount_amount: l.discount_amount,
          net_amount: l.net_amount,
          tax_amount: l.tax_amount,
          gross_amount: l.gross_amount
        })),
        subtotal_excl_tax: p.subtotal_excl_tax,
        tax_total: p.tax_total,
        grand_total: p.grand_total,
        company_profile: { name: p.company_profile?.name, legalName: p.company_profile?.legalName }
      }
    });
  }
  return res.json({ success: true, data: resolved.preview });
}

export function getInvoicePreviewPdf(req, res) {
  const resolved = resolveAndAuthorizeInvoicePreview(req, res);
  if (!resolved) return;
  if ((req.db.invoices || []).some((invoice) => invoice.id === req.params.id && invoice.source === "pastel")) {
    return res.status(409).json({ success: false, code: "PASTEL_INVOICE", message: "This invoice was issued in Pastel. Open the Pastel copy. ORAC does not print its own version." });
  }
  return sendPdf(req, res, buildInvoicePreviewPdfModel(resolved.preview));
}

// ===========================================================================
// 3. Request & Order Acknowledgment
// ===========================================================================
const ORDER_ACK_ROLES = [roles.ADMIN, roles.MANAGEMENT, roles.SALES, roles.FINANCE, roles.OPERATIONS, roles.CLIENT_VIEWER];

function resolveAndAuthorizeOrderAck(req, res) {
  const actor = assertRole(req, res, ORDER_ACK_ROLES, "Role cannot view order acknowledgment documents.");
  if (!actor) return null;
  const doc = buildOrderAcknowledgmentData(req.db, req.params.id);
  if (!doc) {
    if (actor.role === roles.CLIENT_VIEWER) {
      deny(res, "Client Viewer cannot access this order acknowledgment.");
      return null;
    }
    res.status(404).json({ success: false, message: "Order acknowledgment record not found." });
    return null;
  }
  if (actor.role === roles.CLIENT_VIEWER && !CLIENT_VISIBLE_QUOTE_STATUSES.includes(doc.quote.status)) {
    deny(res, "This order acknowledgment is not yet available for client viewing.");
    return null;
  }
  if (!assertClientScope(actor, res, doc.client)) return null;
  return { actor, doc };
}

export function getOrderAcknowledgmentDocument(req, res) {
  const resolved = resolveAndAuthorizeOrderAck(req, res);
  if (!resolved) return;
  if (resolved.actor.role === roles.CLIENT_VIEWER) {
    return res.json({ success: true, data: shapeOrderAckForClient(resolved.doc) });
  }
  return res.json({ success: true, data: resolved.doc });
}

export function getOrderAcknowledgmentPdf(req, res) {
  const resolved = resolveAndAuthorizeOrderAck(req, res);
  if (!resolved) return;
  return sendPdf(req, res, buildOrderAcknowledgmentPdfModel(resolved.doc));
}

// ===========================================================================
// 4. Customer Delivery Note (Outbound POD & Wave 2 Placeholder Template)
// ===========================================================================
const DELIVERY_NOTE_ROLES = [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.FINANCE, roles.SUPERVISOR, roles.CLIENT_VIEWER];

function resolveAndAuthorizeDeliveryNote(req, res) {
  const actor = assertRole(req, res, DELIVERY_NOTE_ROLES, "Role cannot view delivery note documents.");
  if (!actor) return null;
  const doc = buildDeliveryNoteData(req.db, req.params.id);
  if (!doc) {
    if (actor.role === roles.CLIENT_VIEWER || actor.role === roles.SUPERVISOR) {
      deny(res, "You are not authorised to view this delivery note.");
      return null;
    }
    res.status(404).json({ success: false, message: "Delivery note or order not found." });
    return null;
  }
  if (!assertClientScope(actor, res, doc.client)) return null;
  if (actor.role === roles.SUPERVISOR && !supervisorAssignedToDispatch(req.db, actor, doc.dispatch?.id)) {
    deny(res, "Supervisor can only view delivery notes for assigned dispatches.");
    return null;
  }
  if (actor.role === roles.CLIENT_VIEWER && (!doc.is_verified || doc.is_placeholder)) {
    res.status(409).json({ success: false, message: "Customer delivery note requires verified proof of delivery." });
    return null;
  }
  return { actor, doc };
}

export function getDeliveryNoteDocument(req, res) {
  const resolved = resolveAndAuthorizeDeliveryNote(req, res);
  if (!resolved) return;
  if (resolved.actor.role === roles.CLIENT_VIEWER) {
    return res.json({ success: true, data: shapeDeliveryNoteForClient(resolved.doc) });
  }
  return res.json({ success: true, data: resolved.doc });
}

export function getDeliveryNotePdf(req, res) {
  const resolved = resolveAndAuthorizeDeliveryNote(req, res);
  if (!resolved) return;
  return sendPdf(req, res, buildDeliveryNotePdfModel(resolved.doc));
}

// ===========================================================================
// 5. Printable Finance Open Orders & Billing Schedule PDF (#schedule)
// ===========================================================================
const FINANCE_SCHEDULE_ROLES = [roles.ADMIN, roles.FINANCE];

export function getFinanceSchedulePdf(req, res) {
  if (!assertRole(req, res, FINANCE_SCHEDULE_ROLES, "Role cannot export Finance schedule PDFs.")) return;
  const model = buildFinanceSchedulePdfModel(req.db, req.query || {});
  return sendPdf(req, res, model);
}
