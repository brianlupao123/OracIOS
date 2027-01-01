import { linkedQuoteSite } from "../serviceRequestRules.js";
import { resolveCommercialMineSite } from "../services/entityHierarchy.js";
import { roles } from "../permissions.js";
import { toPublicUser } from "../accountTokens.js";
import { CLIENT_VISIBLE_QUOTE_STATUSES } from "./coreController.js";
import { fromCents, PROVISIONAL_VAT_NOTICE, TAX_STATUSES } from "../quoteCalculation.js";
import { isEligibleForDb } from "../timesheetEligibility.js";
import { generateControlledPdf, humanizeTimestamp, formatCurrency, formatMoneyCurrency } from "../pdfGenerator.js";
import { shapeDocumentForClient } from "../clientAllowlist.js";
import { findWorksheetRegisterCoverageSummary } from "../wave2Documents.js";
import { findDeliveryAttachmentMeta } from "../customerDeliveries.js";
import {
  evaluateInvoiceDocumentEvidence,
  formatDeliveryRefsSummary,
  isVerifiedCustomerDelivery
} from "../invoiceEvidenceRules.js";

function getActor(req) {
  return req.user?.id ? req.db.users.find((u) => u.id === req.user.id) : null;
}

function deny(res, message) {
  return res.status(403).json({ success: false, message });
}

function roleAllowed(actor, allowedRoles) {
  return Boolean(actor?.is_active) && allowedRoles.includes(actor.role);
}

function assertDocumentRole(req, res, allowedRoles, message) {
  const actor = getActor(req);
  if (!roleAllowed(actor, allowedRoles)) {
    deny(res, message);
    return false;
  }
  if (actor.role === roles.CLIENT_VIEWER && !actor.client_id) {
    deny(res, "Client Viewer is not linked to a client account.");
    return false;
  }
  return true;
}

function assertClientAccess(req, res, client) {
  const actor = getActor(req);
  if (actor?.role === roles.CLIENT_VIEWER) {
    if (!actor.client_id || !client || client.id !== actor.client_id) {
      deny(res, "Client Viewer cannot access another client's documents.");
      return false;
    }
  }
  return true;
}

// Supervisor scope. Mirrors dispatchController.isAssignedToDispatch and
// coreController.scopeOperationalData: a Supervisor is in scope only when named on the
// dispatch or on a linked worksheet. Ownership that cannot be established fails closed.
function supervisorInScope(db, actor, job, worksheet) {
  if (worksheet?.supervisor_id === actor.id) return true;
  if (!job) return false;
  return job.assigned_supervisor_id === actor.id ||
    job.supervisor_id === actor.id ||
    (db.field_worksheets || []).some((item) => item.dispatch_card_id === job.id && item.supervisor_id === actor.id);
}

function assertQuoteAccess(req, res, doc) {
  const actor = getActor(req);
  const allowed = [roles.ADMIN, roles.MANAGEMENT, roles.SALES, roles.FINANCE, roles.OPERATIONS, roles.CLIENT_VIEWER];
  if (!roleAllowed(actor, allowed)) {
    deny(res, `Role ${actor?.role || "Unknown"} cannot view quote documents.`);
    return false;
  }
  // Client Viewers can only see quotes in visible statuses (Sent or later)
  if (actor.role === roles.CLIENT_VIEWER && !CLIENT_VISIBLE_QUOTE_STATUSES.includes(doc.quote.status)) {
    deny(res, "This quotation is not yet available for client viewing.");
    return false;
  }
  return assertClientAccess(req, res, doc.client);
}

function assertDispatchAccess(req, res, doc) {
  const actor = getActor(req);
  const allowed = [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.SUPERVISOR, roles.FINANCE, roles.TECHNICIAN];
  if (!roleAllowed(actor, allowed)) {
    deny(res, `Role ${actor?.role || "Unknown"} cannot view job card documents.`);
    return false;
  }
  if (!assertClientAccess(req, res, doc.client)) return false;
  if (actor.role === roles.SUPERVISOR && !supervisorInScope(req.db, actor, doc.job, null)) {
    deny(res, "Supervisor can only view assigned job cards.");
    return false;
  }
  if (actor.role === roles.TECHNICIAN) {
    const assignedWorksheet = req.db.field_worksheets.some((worksheet) => worksheet.dispatch_card_id === doc.job.id && worksheet.technician_id === actor.id);
    const onRoster = (doc.job.assigned_technician_ids || []).includes(actor.id);
    if (!assignedWorksheet && !onRoster && doc.job.assigned_technician_id !== actor.id) {
      deny(res, "Technician can only view assigned job cards.");
      return false;
    }
  }
  return true;
}

function assertWorksheetAccess(req, res, doc) {
  const actor = getActor(req);
  const allowed = [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.SUPERVISOR, roles.TECHNICIAN, roles.CLIENT_VIEWER];
  if (!roleAllowed(actor, allowed)) {
    deny(res, `Role ${actor?.role || "Unknown"} cannot view worksheet documents.`);
    return false;
  }
  if (!assertClientAccess(req, res, doc.client)) return false;
  if (actor.role === roles.SUPERVISOR && !supervisorInScope(req.db, actor, doc.job, doc.worksheet)) {
    deny(res, "Supervisor can only view worksheets for assigned jobs.");
    return false;
  }
  if (actor.role === roles.TECHNICIAN && doc.worksheet.technician_id !== actor.id) {
    deny(res, "Technician can only view assigned worksheets.");
    return false;
  }
  return true;
}

function assertInvoiceAccess(req, res, doc) {
  const actor = getActor(req);
  const allowed = [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE, roles.CLIENT_VIEWER];
  if (!roleAllowed(actor, allowed)) {
    deny(res, `Role ${actor?.role || "Unknown"} cannot view invoice documents.`);
    return false;
  }
  return assertClientAccess(req, res, doc.client);
}

function assertPoAccess(req, res, doc) {
  const actor = getActor(req);
  const allowed = [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE, roles.OPERATIONS, roles.CLIENT_VIEWER];
  if (!roleAllowed(actor, allowed)) {
    deny(res, `Role ${actor?.role || "Unknown"} cannot view PO documents.`);
    return false;
  }
  return assertClientAccess(req, res, doc.client);
}

function hierarchyForEquipment(db, equipment) {
  const section = equipment ? db.plant_sections.find((item) => item.id === equipment.plant_section_id) : null;
  const plant = section ? db.plants.find((item) => item.id === section.plant_id) : null;
  const mine_site = plant ? db.mine_sites.find((item) => item.id === plant.mine_site_id) : null;
  return { mine_site, plant, section };
}

function commercialHierarchy(db, equipment, quote, job) {
  const hierarchy = hierarchyForEquipment(db, equipment);
  const site = resolveCommercialMineSite(db, quote, job);
  if (!site) return hierarchy;
  if (hierarchy.mine_site?.id === site.id) return { ...hierarchy, mine_site: site };
  return { mine_site: site, plant: null, section: null };
}

// Document payloads carry the public user shape only: the raw record holds a password hash and, for
// contractors, the encrypted payment-details envelope.
function findUser(db, id) {
  const user = id ? db.users?.find((u) => u.id === id) || null : null;
  return user ? toPublicUser(user) : null;
}

function findQuoteDoc(db, id) {
  const quote = db.quotes.find((q) => q.id === id);
  if (!quote) return null;
  const client = db.clients.find((c) => c.id === quote.client_id);
  const lines = db.quote_lines.filter((l) => l.quotation_id === quote.id);
  const equipment = db.equipment_tags?.find((e) => e.id === quote.equipment_tag_id);
  const preparedBy = findUser(db, quote.sales_owner_id || quote.created_by);
  const approvedBy = findUser(db, quote.approved_by || quote.commercial_approved_by);
  const lead = quote.source_lead_id ? (db.leads || []).find((l) => l.id === quote.source_lead_id) : null;
  const sr = quote.service_request_id ? (db.service_requests || []).find((s) => s.id === quote.service_request_id) : null;
  const requestRef = lead?.reference || lead?.lead_number || sr?.reference || sr?.request_number || quote.source_lead_id || quote.service_request_id || null;
  return {
    quote,
    client,
    lines,
    equipment,
    hierarchy: hierarchyForEquipment(db, equipment),
    request_site_name: quote.mine_site_name || (quote.status === "Draft" ? linkedQuoteSite(db, quote)?.name : null),
    prepared_by_user: preparedBy,
    approved_by_user: approvedBy,
    request_reference: requestRef,
    company_profile: db.company_profile
  };
}

function findDispatchDoc(db, id) {
  const job = db.dispatch_cards.find((d) => d.id === id);
  if (!job) return null;
  const quote = db.quotes.find((q) => q.id === job.quotation_id);
  const client = db.clients.find((c) => c.id === quote?.client_id);
  const equipment = db.equipment_tags.find((e) => e.id === job.equipment_tag_id);
  const po = db.purchase_orders.find((p) => p.quotation_id === job.quotation_id);
  const worksheets = db.field_worksheets.filter((worksheet) => worksheet.dispatch_card_id === job.id);
  const crewIds = [...new Set([
    ...(Array.isArray(job.assigned_technician_ids) ? job.assigned_technician_ids : []),
    ...(job.assigned_technician_id ? [job.assigned_technician_id] : [])
  ])];
  const assignedCrew = crewIds
    .map((uid) => findUser(db, uid))
    .filter(Boolean)
    .map((u) => ({ id: u.id, name: u.name || u.email || u.id, trade: u.trade || "General" }));
  const ppeCount = (db.pre_dispatch_ppe_checklists || []).filter((p) => p.dispatch_card_id === job.id).length;
  const toolboxCount = (db.toolbox_talks || []).filter((t) => t.dispatch_card_id === job.id).length;
  const jsaCount = (db.jsa_records || []).filter((j) => j.dispatch_card_id === job.id).length;
  return {
    job,
    quote,
    client,
    equipment,
    po,
    worksheets,
    assigned_crew: assignedCrew,
    safety_prerequisites: { ppe_count: ppeCount, toolbox_count: toolboxCount, jsa_count: jsaCount },
    action_owner: findUser(db, job.created_by || job.assigned_supervisor_id),
    hierarchy: commercialHierarchy(db, equipment, quote, job),
    supervisor: findUser(db, job.assigned_supervisor_id),
    company_profile: db.company_profile
  };
}

function findWorksheetDoc(db, id) {
  const worksheet = db.field_worksheets.find((w) => w.id === id);
  if (!worksheet) return null;
  const job = db.dispatch_cards.find((d) => d.id === worksheet.dispatch_card_id);
  const quote = job ? db.quotes.find((q) => q.id === job.quotation_id) : null;
  const po = job ? (db.purchase_orders || []).find((p) => p.id === job.purchase_order_id || (quote && p.quotation_id === quote.id)) : null;
  const client = quote ? db.clients.find((c) => c.id === quote.client_id) : null;
  const equipment = job ? db.equipment_tags.find((e) => e.id === job.equipment_tag_id) : null;
  const materialUsage = job
    ? (db.material_usage || [])
        .filter((m) => m.dispatch_card_id === job.id)
        .map((m) => ({ id: m.id, description: m.description || m.stock_item_id || "Material", quantity: m.quantity_used ?? 0, unit_of_measure: m.unit_of_measure || "each" }))
    : [];
  const v5PaperSig = (db.v5_paper_signatures || []).filter((s) => s.sheet_id === worksheet.id).slice(-1)[0] || null;
  const registerCoverage = findWorksheetRegisterCoverageSummary(db, worksheet);
  return {
    worksheet,
    job,
    quote,
    po,
    client,
    equipment,
    hierarchy: commercialHierarchy(db, equipment, quote, job),
    technician: findUser(db, worksheet.technician_id),
    approved_by_user: findUser(db, worksheet.approved_by),
    material_usage: materialUsage,
    v5_paper_signature: v5PaperSig,
    register_coverage: registerCoverage,
    company_profile: db.company_profile
  };
}

function findInvoiceDoc(db, id) {
  const legacyInv = (db.invoices || []).find((i) => i.id === id) || null;
  const v5Inv = !legacyInv ? ((db.v5_invoices || []).find((i) => i.id === id) || null) : null;
  const invoice = legacyInv || v5Inv;
  if (!invoice) return null;

  const po = (db.purchase_orders || []).find((p) => p.id === invoice.purchase_order_id) || null;
  const job = (db.dispatch_cards || []).find((d) => d.id === invoice.dispatch_card_id) || null;
  const quoteId = job?.quotation_id || invoice.quotation_id || po?.quotation_id || null;
  const quote = quoteId ? (db.quotes || []).find((q) => q.id === quoteId) || null : null;
  const clientId = quote?.client_id || invoice.client_id || null;
  const client = clientId ? (db.clients || []).find((c) => c.id === clientId) || null : null;
  const equipment = job ? (db.equipment_tags || []).find((e) => e.id === job.equipment_tag_id) || null : null;

  const lines = legacyInv
    ? (db.invoice_lines || []).filter((l) => l.invoice_id === invoice.id)
    : (db.v5_invoice_lines || []).filter((l) => l.invoice_id === invoice.id);
  const effectiveLines = lines.length ? lines : (invoice.lines || []);
  const worksheets = job
    ? (db.field_worksheets || []).filter((worksheet) => worksheet.dispatch_card_id === job.id && isEligibleForDb(db, worksheet))
    : [];

  const allDeliveries = [...(db.customer_deliveries || []), ...(db.delivery_notes || [])];
  const citedDeliveryIds = new Set(effectiveLines.map((l) => l.delivery_id).filter(Boolean));
  if (v5Inv) {
    for (const cons of db.v5_invoice_source_consumption || []) {
      if (cons.invoice_id === invoice.id && ["customer_delivery", "delivery_note"].includes(cons.source_type) && cons.source_id) {
        citedDeliveryIds.add(cons.source_id);
      }
    }
  }
  const seenDel = new Set();
  const verifiedDeliveries = allDeliveries.filter((dn) => {
    if (!dn?.id || seenDel.has(dn.id)) return false;
    const matchesOrder = citedDeliveryIds.has(dn.id) ||
      (quote && dn.quotation_id === quote.id) ||
      (po && dn.purchase_order_id === po.id) ||
      (job && dn.dispatch_card_id === job.id);
    if (!matchesOrder || !isVerifiedCustomerDelivery(dn, null)) return false;
    seenDel.add(dn.id);
    return true;
  }).map((dn) => {
    const proofAttachment = findDeliveryAttachmentMeta(db, dn);
    return proofAttachment ? { ...dn, proof_attachment: proofAttachment } : dn;
  });

  return {
    invoice,
    po,
    job,
    quote,
    client,
    equipment,
    lines: effectiveLines,
    worksheets,
    verifiedDeliveries,
    hierarchy: commercialHierarchy(db, equipment, quote, job),
    generated_by_user: findUser(db, invoice.generated_by || invoice.issued_by),
    company_profile: db.company_profile
  };
}

function findPoDoc(db, id) {
  const po = db.purchase_orders.find((p) => p.id === id);
  if (!po) return null;
  const quote = db.quotes.find((q) => q.id === po.quotation_id);
  const client = quote ? db.clients.find((c) => c.id === quote.client_id) : null;
  return { po, quote, client, company_profile: db.company_profile };
}

export const getQuoteDocument = (req, res) => {
  if (!assertDocumentRole(req, res, [roles.ADMIN, roles.MANAGEMENT, roles.SALES, roles.FINANCE, roles.OPERATIONS, roles.CLIENT_VIEWER], "Role cannot view quote documents.")) return;
  const doc = findQuoteDoc(req.db, req.params.id);
  if (!doc) return res.status(404).json({ success: false, message: "Quote not found." });
  if (!assertQuoteAccess(req, res, doc)) return;
  const actor = getActor(req);
  if (actor?.role === roles.CLIENT_VIEWER) {
    return res.json({ success: true, data: shapeDocumentForClient("quote", doc) });
  }
  res.json({ success: true, data: doc });
};

export const getDispatchDocument = (req, res) => {
  if (!assertDocumentRole(req, res, [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.SUPERVISOR, roles.FINANCE, roles.TECHNICIAN], "Role cannot view job card documents.")) return;
  const doc = findDispatchDoc(req.db, req.params.id);
  if (!doc) return res.status(404).json({ success: false, message: "Dispatch card not found." });
  if (!assertDispatchAccess(req, res, doc)) return;
  res.json({ success: true, data: doc });
};

export const getWorksheetDocument = (req, res) => {
  if (!assertDocumentRole(req, res, [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.SUPERVISOR, roles.TECHNICIAN, roles.CLIENT_VIEWER], "Role cannot view worksheet documents.")) return;
  const doc = findWorksheetDoc(req.db, req.params.id);
  if (!doc) return res.status(404).json({ success: false, message: "Timesheet not found." });
  if (!assertWorksheetAccess(req, res, doc)) return;
  if (getActor(req).role === roles.CLIENT_VIEWER && !isEligibleForDb(req.db, doc.worksheet)) {
    return res.status(409).json({ success: false, message: "Client completion document requires a supervisor-approved worksheet." });
  }
  const actor = getActor(req);
  if (actor?.role === roles.CLIENT_VIEWER) {
    return res.json({ success: true, data: shapeDocumentForClient("worksheet", doc) });
  }
  res.json({ success: true, data: doc });
};

export const getInvoiceDocument = (req, res) => {
  if (!assertDocumentRole(req, res, [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE, roles.CLIENT_VIEWER], "Role cannot view invoice documents.")) return;
  const doc = findInvoiceDoc(req.db, req.params.id);
  if (!doc) return res.status(404).json({ success: false, message: "Invoice not found." });
  if (!assertInvoiceAccess(req, res, doc)) return;
  if (!doc.po || doc.po.status !== "verified" || !String(doc.po.po_reference || "").trim()) {
    return res.status(409).json({ success: false, message: "Invoice document blocked: no verified PO reference on file." });
  }
  if (doc.po.requires_amendment) {
    return res.status(409).json({ success: false, message: "Invoice document blocked: PO amendment is required." });
  }
  const evidenceErr = evaluateInvoiceDocumentEvidence(req.db, doc);
  if (evidenceErr) {
    return res.status(evidenceErr.status).json({ success: false, code: evidenceErr.code, message: evidenceErr.message });
  }
  const actor = getActor(req);
  if (actor?.role === roles.CLIENT_VIEWER) {
    return res.json({ success: true, data: shapeDocumentForClient("invoice", doc) });
  }
  res.json({ success: true, data: doc });
};

export const getPoDocument = (req, res) => {
  if (!assertDocumentRole(req, res, [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE, roles.OPERATIONS, roles.CLIENT_VIEWER], "Role cannot view PO documents.")) return;
  const doc = findPoDoc(req.db, req.params.id);
  if (!doc) return res.status(404).json({ success: false, message: "Purchase order not found." });
  if (!assertPoAccess(req, res, doc)) return;
  const actor = getActor(req);
  if (actor?.role === roles.CLIENT_VIEWER) {
    return res.json({ success: true, data: shapeDocumentForClient("po", doc) });
  }
  res.json({ success: true, data: doc });
};

// --- Printable PDF endpoints ---
//
// Every helper below builds a plain "model" object (see pdfGenerator.js for
// the shape) out of real, already-authorized record data only. A field that
// the current record genuinely does not have is passed through as an
// explicit `{ value: "...", placeholder: true }` entry rather than being
// invented or silently dropped - the renderer then draws it in italic with
// a distinct color so a reader can tell "recorded as blank/pending" apart
// from "this renderer lost the data". No commercial figure, legal wording,
// tax treatment, or payment term is asserted here unless it comes directly
// from a real field on the record.

const FALLBACK_COMPANY = { name: "Orac Systems", legalName: "Handon Enterprises (Pvt) Ltd" };

// Exported so other controllers producing controlled PDFs (e.g. the
// Chat B Timesheet period pack) can reuse the same company header instead
// of duplicating the fallback logic.
export function companyFromProfile(company_profile) {
  return {
    name: company_profile?.company_name || FALLBACK_COMPANY.name,
    legalName: company_profile?.legal_name || FALLBACK_COMPANY.legalName,
    brandPrimary: company_profile?.brand_primary
  };
}

function hierarchyValue(hierarchy) {
  const parts = [hierarchy?.mine_site?.name, hierarchy?.plant?.name, hierarchy?.section?.name].filter(Boolean);
  return parts.length ? { value: parts.join(" > ") } : { value: "Not recorded", placeholder: true };
}

function clientValue(client) {
  return client?.name ? { value: client.name } : { value: "Not recorded", placeholder: true };
}

function refValue(value, label) {
  return value ? { value: String(value) } : { value: `${label || "Not"} assigned`, placeholder: true };
}

function nameOrPending(user, pendingLabel = "Pending") {
  return user?.name ? { value: user.name } : { value: pendingLabel, placeholder: true };
}

const CONTROLLED_NOTE = "Controlled record generated by Orac-IOS. Not valid if altered outside the system.";

function quoteLineRows(lines) {
  return (lines || []).map((l) => [
    l.description || "",
    String(l.quantity ?? ""),
    formatCurrency(l.unit_price),
    formatCurrency(l.line_total ?? (Number(l.quantity) || 0) * (Number(l.unit_price) || 0))
  ]);
}

const LINE_ITEM_COLUMNS = [
  { label: "Description", weight: 4 },
  { label: "Qty", weight: 1, align: "right" },
  { label: "Unit Price", weight: 1.4, align: "right" },
  { label: "Line Total", weight: 1.4, align: "right" }
];

function sendControlledPdf(res, model) {
  res.type("application/pdf").send(generateControlledPdf(model));
}

export const getQuotePdf = (req, res) => {
  if (!assertDocumentRole(req, res, [roles.ADMIN, roles.MANAGEMENT, roles.SALES, roles.FINANCE, roles.OPERATIONS, roles.CLIENT_VIEWER], "Role cannot view quote documents.")) return;
  const doc = findQuoteDoc(req.db, req.params.id);
  if (!doc) return res.status(404).json({ success: false, message: "Quote not found." });
  if (!assertQuoteAccess(req, res, doc)) return;
  sendControlledPdf(res, controlledQuoteModel(doc));
};

export function buildControlledQuoteModel(db, quoteId) {
  const doc = findQuoteDoc(db, quoteId);
  return doc ? controlledQuoteModel(doc) : null;
}

function controlledQuoteModel(doc) {
  const q = doc.quote;

  // --- Build work-package-grouped line items ---
  const workPackages = q.work_packages || [];
  const wpMap = new Map(workPackages.map((wp) => [wp.id, wp.title || wp.name || wp.id]));

  // Group lines by work_package_id
  const linesByWp = new Map();
  for (const line of doc.lines) {
    const wpId = line.work_package_id || "wp_01";
    if (!linesByWp.has(wpId)) linesByWp.set(wpId, []);
    linesByWp.get(wpId).push(line);
  }

  // Build sections array
  const sections = [];

  // Site Reference
  sections.push({
    type: "keyvalue",
    heading: "Site Reference",
    items: [{ label: "Location", ...(doc.request_site_name ? { value: doc.request_site_name } : hierarchyValue(doc.hierarchy)) }]
  });

  // Scope Summary (if present)
  if (q.scope_summary) {
    sections.push({
      type: "paragraph",
      heading: "Scope of Work",
      text: q.scope_summary
    });
  }

  // Assumptions (if present)
  if (q.assumptions) {
    sections.push({
      type: "paragraph",
      heading: "Assumptions & Exclusions",
      text: q.assumptions
    });
  }

  const cur = q.currency || "USD";
  const quoteRevision = q.revision_number ?? q.version ?? 0;

  // Line item columns — 7-column controlled quotation layout
  const QUOTE_LINE_COLUMNS = [
    { label: "Type", weight: 1 },
    { label: "Role / Resource", weight: 1.5 },
    { label: "Description", weight: 3 },
    { label: "Qty", weight: 0.7, align: "right" },
    { label: "UoM", weight: 0.8 },
    { label: `Rate (${cur})`, weight: 1.2, align: "right" },
    { label: `Total (${cur})`, weight: 1.2, align: "right" }
  ];

  // Emit a table per work package
  for (const [wpId, wpLines] of linesByWp) {
    const wpName = wpMap.get(wpId) || wpId;
    const rows = wpLines.map((l) => {
      const unitPrice = Number.isInteger(l.unit_price_cents) ? fromCents(l.unit_price_cents) : Number(l.unit_price || 0);
      const lineTotal = Number.isInteger(l.line_total_cents) ? fromCents(l.line_total_cents) : Number(l.line_total ?? (Number(l.quantity) || 0) * unitPrice);
      // Stored cost types ("material", "labour", "plant_hire") are shown as words.
      const costType = String(l.cost_type || "material").replace(/_/g, " ");
      return [
        costType.charAt(0).toUpperCase() + costType.slice(1),
        l.resource_role || "-",
        l.description || "",
        String(l.quantity ?? ""),
        l.unit_of_measure || "each",
        formatCurrency(unitPrice),
        formatCurrency(lineTotal)
      ];
    });

    const wpSubtotalCents = wpLines.reduce((sum, l) => {
      if (Number.isInteger(l.line_total_cents)) return sum + l.line_total_cents;
      const unitPrice = Number.isInteger(l.unit_price_cents) ? fromCents(l.unit_price_cents) : Number(l.unit_price || 0);
      const lineTotal = Number(l.line_total ?? (Number(l.quantity) || 0) * unitPrice);
      return sum + Math.round(lineTotal * 100);
    }, 0);

    sections.push({
      type: "table",
      heading: linesByWp.size > 1 ? `Work Package: ${wpName}` : "Line Items",
      columns: QUOTE_LINE_COLUMNS,
      rows: rows,
      emptyMessage: "No line items in this work package.",
      totalsRow: rows.length ? [null, null, null, null, null, "Subtotal", formatCurrency(wpSubtotalCents / 100)] : null
    });
  }

  // If no lines at all, show empty table
  if (linesByWp.size === 0) {
    sections.push({
      type: "table",
      heading: "Line Items",
      columns: QUOTE_LINE_COLUMNS,
      rows: [],
      emptyMessage: "No line items recorded for this quotation."
    });
  }

  // --- Commercial Summary ---
  const preTaxCents = Number.isInteger(q.pre_tax_total_cents) ? q.pre_tax_total_cents : Math.round(Number(q.total_amount || 0) * 100);
  const discountPercent = Number(q.discount_percent || 0);
  const discountCents = Number.isInteger(q.discount_cents) ? q.discount_cents : Math.round(preTaxCents * (discountPercent / 100));
  const netSubtotalCents = Number.isInteger(q.net_subtotal_cents) ? q.net_subtotal_cents : Math.max(0, preTaxCents - discountCents);
  const taxTotalCents = Number.isInteger(q.tax_total_cents) ? q.tax_total_cents : 0;
  const grandTotalCents = Number.isInteger(q.grand_total_cents) ? q.grand_total_cents : (netSubtotalCents + taxTotalCents);
  const taxStatus = q.tax_status || "unconfigured";
  const appliedTaxRate = q.applied_tax_rate;

  const summaryItems = [
    { label: "Subtotal (excl. VAT)", value: formatCurrency(preTaxCents / 100) },
  ];

  if (discountPercent > 0) {
    summaryItems.push({ label: `Discount (${discountPercent}%)`, value: `-${formatCurrency(discountCents / 100)}` });
    summaryItems.push({ label: "Net Subtotal", value: formatCurrency(netSubtotalCents / 100) });
  }

  // Tax line
  if (taxStatus === "taxable" || taxStatus === "provisional") {
    const rateLabel = appliedTaxRate != null ? `${Number((appliedTaxRate * 100).toFixed(6))}%` : "TBD";
    summaryItems.push({ label: `VAT @ ${rateLabel}`, value: formatCurrency(taxTotalCents / 100) });
  } else if (taxStatus === "zero-rated") {
    summaryItems.push({ label: "VAT (Zero-Rated)", value: formatCurrency(0) });
  } else if (taxStatus === "exempt") {
    summaryItems.push({ label: "VAT (Exempt)", value: formatCurrency(0) });
  } else {
    summaryItems.push({ label: "VAT", value: "Not configured", placeholder: true });
  }

  summaryItems.push({ label: `Grand Total (${cur})`, value: formatCurrency(grandTotalCents / 100) });

  sections.push({
    type: "keyvalue",
    heading: "Commercial Summary",
    items: summaryItems
  });

  // --- Tax Treatment Notice ---
  if (taxStatus === "provisional") {
    sections.push({
      type: "notice",
      tone: "warning",
      text: PROVISIONAL_VAT_NOTICE
    });
  } else if (taxStatus === "unconfigured") {
    sections.push({
      type: "notice",
      tone: "warning",
      text: "Tax treatment has not been configured for this quotation."
    });
  }

  // --- Commercial Terms & Conditions ---
  const validityDays = q.validity_days || 30;
  const termsText = [
    `This quotation is valid for ${validityDays} calendar days from the date of issue.`,
    `All prices are quoted in ${cur}.`,
    "Payment terms are as per the governing purchase order or contract.",
    "Scope changes after acceptance may result in a revised quotation.",
    "This quotation is subject to the standard terms and conditions of Orac Systems."
  ].join(" ");

  sections.push({
    type: "paragraph",
    heading: "Commercial Terms & Conditions",
    text: termsText
  });

  sections.push({
    type: "keyvalue",
    heading: "Approval Record",
    items: [
      { label: "Prepared By", ...nameOrPending(doc.prepared_by_user, "Not recorded") },
      { label: "Approved By", value: doc.approved_by_user?.name ? `${doc.approved_by_user.name}${q.approved_at ? ` · ${humanizeTimestamp(q.approved_at)}` : ""}` : "Pending approval", placeholder: !doc.approved_by_user?.name }
    ]
  });

  // --- Dual Signoff ---
  sections.push({
    type: "signoff",
    boxes: [
      { label: "Orac Systems — Authorised Signatory" },
      { label: "Client Acceptance — Authorised Signatory" }
    ]
  });

  // --- Build header meta ---
  const taxStatusLabel = taxStatus === "provisional" ? "Provisional"
    : taxStatus === "taxable" ? "Taxable"
    : taxStatus === "zero-rated" ? "Zero-Rated"
    : taxStatus === "exempt" ? "Exempt"
    : "Not Configured";

  const headerMeta = [
    { label: "Prepared", ...(humanizeTimestamp(q.created_at) ? { value: humanizeTimestamp(q.created_at) } : { value: "Not recorded", placeholder: true }) },
    { label: "Client", value: doc.client?.name ? `${doc.client.name}${doc.client.account_code ? ` (${doc.client.account_code})` : ""}` : "Not recorded", placeholder: !doc.client?.name },
    { label: "Revision / Req", value: `Rev ${quoteRevision}${doc.request_reference ? ` · ${doc.request_reference}` : ""}` },
    ...(q.pastel_reference ? [{ label: "Pastel reference", value: q.pastel_reference }] : []),
    { label: "Valid Until", value: humanizeTimestamp(q.valid_until) || `${validityDays} days from issue` },
    { label: "Currency", value: cur },
    { label: "Tax / Tag", value: `${taxStatusLabel}${doc.equipment?.tag_code ? ` · ${doc.equipment.tag_code}` : ""}` }
  ];

  return {
    documentType: "QUOTATION",
    documentTypeLabel: "Controlled Quotation",
    documentNumber: q.quote_number || null,
    status: q.status || "Draft",
    company: companyFromProfile(doc.company_profile),
    generatedAtLabel: "Generated",
    generatedAt: humanizeTimestamp(new Date().toISOString()),
    controlledNote: CONTROLLED_NOTE,
    headerMeta,
    sections
  };
}

export const getJobCardPdf = (req, res) => {
  if (!assertDocumentRole(req, res, [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.SUPERVISOR, roles.FINANCE, roles.TECHNICIAN], "Role cannot view job card documents.")) return;
  const doc = findDispatchDoc(req.db, req.params.id);
  if (!doc) return res.status(404).json({ success: false, message: "Job Card not found." });
  if (!assertDispatchAccess(req, res, doc)) return;

  const dispatchReference = doc.job.dispatch_number || doc.job.id;
  const quoteLines = doc.quote ? req.db.quote_lines.filter((l) => l.quotation_id === doc.quote.id) : [];
  const scopeText = quoteLines.length
    ? quoteLines.map((l) => `${l.description} (qty ${l.quantity})`).join("; ")
    : "";

  const crewSummary = (doc.assigned_crew || []).length
    ? doc.assigned_crew.map((m) => `${m.name} (${m.trade})`).join(", ")
    : "Not assigned";
  const safety = doc.safety_prerequisites || { ppe_count: 0, toolbox_count: 0, jsa_count: 0 };
  const approvedWsCount = (doc.worksheets || []).filter((w) => isEligibleForDb(req.db, w)).length;
  const quoteRevisionLabel = doc.quote
    ? `${doc.quote.quote_number || doc.quote.id} (rev ${doc.quote.revision_number ?? doc.quote.version ?? 0})`
    : "Not linked";

  const model = {
    documentType: "JOB_CARD",
    documentTypeLabel: "Job Card",
    documentNumber: dispatchReference,
    status: doc.job.status || "Unknown",
    company: companyFromProfile(doc.company_profile),
    generatedAtLabel: "Generated",
    generatedAt: humanizeTimestamp(new Date().toISOString()),
    controlledNote: CONTROLLED_NOTE,
    headerMeta: [
      { label: "Client", ...clientValue(doc.client) },
      { label: "Equipment Tag", ...refValue(doc.equipment?.tag_code, "No tag") },
      { label: "Quote / Revision", value: quoteRevisionLabel, placeholder: !doc.quote },
      { label: "Verified PO", ...refValue(doc.po?.po_reference, "Pending PO") },
      { label: "Action Owner", ...nameOrPending(doc.action_owner) },
      { label: "Urgency", value: doc.job.started_before_po ? "URGENT" : "Normal" }
    ],
    sections: [
      {
        type: "keyvalue",
        heading: "Dispatch Details & Crew",
        items: [
          { label: "Location", ...hierarchyValue(doc.hierarchy) },
          { label: "Site Contact", ...refValue(doc.job.site_contact, "Not") },
          { label: "Supervisor", ...nameOrPending(doc.supervisor) },
          { label: "Assigned Crew", value: crewSummary, placeholder: !(doc.assigned_crew || []).length },
          { label: "Scheduled Start", value: humanizeTimestamp(doc.job.scheduled_start) || "Not recorded", placeholder: !doc.job.scheduled_start },
          { label: "Scheduled End", value: humanizeTimestamp(doc.job.scheduled_end) || "Not recorded", placeholder: !doc.job.scheduled_end }
        ]
      },
      {
        type: "table",
        heading: "Safety Prerequisites & Completion Evidence",
        columns: [
          { label: "Control / Record", weight: 2.2 },
          { label: "Status / Count", weight: 2.2 },
          { label: "Owner", weight: 1.5 }
        ],
        rows: [
          ["Pre-Dispatch PPE Checklist", safety.ppe_count ? `${safety.ppe_count} recorded` : "None recorded", doc.supervisor?.name || "Supervisor"],
          ["Toolbox Talk / JSA", `${safety.toolbox_count} talks · ${safety.jsa_count} JSA`, doc.action_owner?.name || "Operations"],
          ["Field Worksheets", `${(doc.worksheets || []).length} total (${approvedWsCount} Supervisor approved)`, crewSummary]
        ]
      },
      doc.job.started_before_po
        ? { type: "paragraph", heading: "Urgent Dispatch Reason", text: doc.job.urgent_reason, placeholder: !doc.job.urgent_reason }
        : null,
      {
        type: "paragraph",
        heading: "Scope of Work",
        text: scopeText,
        placeholder: !scopeText
      },
      { type: "signoff", boxes: [{ label: "Technician Signoff" }, { label: "Supervisor Signoff" }] }
    ].filter(Boolean)
  };
  sendControlledPdf(res, model);
};

export const getWorksheetPdf = (req, res) => {
  if (!assertDocumentRole(req, res, [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.SUPERVISOR, roles.TECHNICIAN, roles.CLIENT_VIEWER], "Role cannot view worksheet documents.")) return;
  const doc = findWorksheetDoc(req.db, req.params.id);
  if (!doc) return res.status(404).json({ success: false, message: "Timesheet not found." });
  if (!assertWorksheetAccess(req, res, doc)) return;
  if (getActor(req).role === roles.CLIENT_VIEWER && !isEligibleForDb(req.db, doc.worksheet)) {
    return res.status(409).json({ success: false, message: "Client completion document requires a supervisor-approved worksheet." });
  }

  const actor = getActor(req);
  const worksheetReference = doc.worksheet.worksheet_reference || doc.worksheet.id;
  const activity = doc.worksheet.activity_description || doc.worksheet.activity;
  const hours = doc.worksheet.hours_logged ?? doc.worksheet.hours;
  const workDate = doc.worksheet.date_logged || doc.worksheet.work_date;
  const jobReference = doc.job?.dispatch_number || doc.job?.id;
  const poReference = doc.po?.po_reference || null;
  const hb = doc.worksheet.hours_breakdown || {};
  const normalH = hb.normal ?? hours ?? 0;
  const ot15H = hb.ot_15 ?? 0;
  const ot20H = hb.ot_20 ?? 0;
  const regCov = doc.register_coverage;

  const historyRows = [
    ["Technician", doc.technician?.name || "Recorded worker", doc.worksheet.submitted_at ? `Submitted (${humanizeTimestamp(doc.worksheet.submitted_at)})` : "Submitted"],
    doc.worksheet.client_acknowledgement
      ? ["Client Representative", doc.worksheet.client_acknowledgement.signer_name || "Client", `Acknowledged (${humanizeTimestamp(doc.worksheet.client_acknowledgement.acknowledged_at) || "Recorded"})`]
      : (doc.v5_paper_signature
        ? ["Client Supervisor (Paper)", doc.v5_paper_signature.client_supervisor_contact?.name || "Named contact", `Paper attested (${doc.v5_paper_signature.evidence_reference || "Recorded"})`]
        : ["Client Representative", "Pending acknowledgement", "Pending"]),
    ["ORAC Supervisor", doc.approved_by_user?.name || "Pending", doc.worksheet.approved_at ? `${doc.worksheet.status || "Pending"} (${humanizeTimestamp(doc.worksheet.approved_at)})` : (doc.worksheet.status || "Pending")]
  ];

  // B7: revision provenance. Each revision is its own field_worksheets row
  // (see reviseWorksheet in timesheetAcknowledgementController.js), linked by
  // revises_worksheet_id / superseded_by / root_worksheet_id. Access control
  // already scopes every revision row identically (technician_id and
  // dispatch_card_id carry over unchanged), so no new authorization is needed
  // here -- this only makes the existing chain visible on the document itself.
  const revisionNumber = doc.worksheet.revision_number || 1;
  const supersededByRevision = doc.worksheet.superseded_by
    ? req.db.field_worksheets.find((w) => w.id === doc.worksheet.superseded_by)
    : null;
  const revisesWorksheet = doc.worksheet.revises_worksheet_id
    ? req.db.field_worksheets.find((w) => w.id === doc.worksheet.revises_worksheet_id)
    : null;
  const revisionStatusText = supersededByRevision
    ? `Superseded by revision ${supersededByRevision.revision_number || revisionNumber + 1}`
    : (doc.worksheet.pending_revision_id ? "Revision pending cutover" : "Current revision");

  const model = {
    documentType: "FIELD_WORKSHEET",
    documentTypeLabel: "Field Worksheet & Timesheet",
    documentNumber: worksheetReference,
    status: doc.worksheet.status || "Unknown",
    company: companyFromProfile(doc.company_profile),
    generatedAtLabel: "Generated",
    generatedAt: humanizeTimestamp(new Date().toISOString()),
    controlledNote: CONTROLLED_NOTE,
    headerMeta: [
      { label: "Client", ...clientValue(doc.client) },
      { label: "Job / PO Ref", value: `${jobReference || "Unlinked"} · ${poReference || "Pending PO"}` },
      { label: "Work Date", value: humanizeTimestamp(workDate) || "Not recorded", placeholder: !workDate },
      { label: "Register Coverage", value: regCov ? (regCov.register_reference || regCov.register_id) : "Not covered", placeholder: !regCov }
    ],
    sections: [
      {
        type: "keyvalue",
        heading: "Worksheet Details",
        items: [
          { label: "Technician / Trade", value: doc.technician?.name ? `${doc.technician.name}${doc.technician.trade ? ` (${doc.technician.trade})` : ""}` : "Pending", placeholder: !doc.technician?.name },
          { label: "Hours Logged", value: hours !== undefined && hours !== null ? String(hours) : "Not recorded", placeholder: hours === undefined || hours === null },
          { label: "Approved By", ...nameOrPending(doc.approved_by_user) },
          { label: "Location", ...hierarchyValue(doc.hierarchy) }
        ]
      },
      {
        type: "table",
        heading: "Time Breakdown",
        columns: [
          { label: "Work Scope", weight: 3.0 },
          { label: "Regular h", weight: 1.0, align: "right" },
          { label: "OT 1.5 h", weight: 1.0, align: "right" },
          { label: "OT 2.0 h", weight: 1.0, align: "right" },
          { label: "Total h", weight: 1.0, align: "right" }
        ],
        rows: [[activity || "Not recorded", String(normalH), String(ot15H), String(ot20H), String(hours ?? normalH)]]
      },
      (doc.material_usage || []).length > 0 ? {
        type: "table",
        heading: "Materials / Equipment Usage",
        columns: [
          { label: "Item / Description", weight: 3.4 },
          { label: "Quantity", weight: 1.0, align: "right" },
          { label: "Unit", weight: 1.0 }
        ],
        rows: doc.material_usage.map((m) => [m.description, String(m.quantity), m.unit_of_measure])
      } : null,
      { type: "paragraph", heading: "Work Completed", text: activity, placeholder: !activity },
      doc.worksheet.supervisor_comment && actor?.role !== roles.CLIENT_VIEWER
        ? { type: "paragraph", heading: "Supervisor Comment", text: doc.worksheet.supervisor_comment }
        : null,
      doc.worksheet.client_acknowledgement
        ? {
            type: "keyvalue",
            heading: "Client Acknowledgement (recorded digitally)",
            items: [
              { label: "Signed By", ...refValue(doc.worksheet.client_acknowledgement.signer_name, "Not") },
              { label: "Signer Role", ...refValue(doc.worksheet.client_acknowledgement.signer_role, "Not") },
              { label: "Acknowledged At", value: humanizeTimestamp(doc.worksheet.client_acknowledgement.acknowledged_at) || "Not recorded", placeholder: !doc.worksheet.client_acknowledgement.acknowledged_at },
              { label: "Evidence Reference", ...refValue(doc.worksheet.client_acknowledgement.evidence_reference, "Not") }
            ]
          }
        : null,
      {
        type: "table",
        heading: "Approval & Sign-Off History",
        columns: [
          { label: "Role", weight: 1.8 },
          { label: "Name / Contact", weight: 2.2 },
          { label: "Recorded Status", weight: 2.2 }
        ],
        rows: historyRows
      },
      {
        type: "keyvalue",
        heading: "Document Revision",
        items: [
          { label: "Revision Number", value: String(revisionNumber) },
          { label: "Revision Status", value: revisionStatusText },
          revisesWorksheet
            ? { label: "Supersedes", value: `Revision ${revisesWorksheet.revision_number || revisionNumber - 1} (${revisesWorksheet.worksheet_reference || revisesWorksheet.id})` }
            : { label: "Supersedes", value: "None — original revision", placeholder: true },
          doc.worksheet.revision_reason
            ? { label: "Revision Reason", value: doc.worksheet.revision_reason }
            : null
        ].filter(Boolean)
      },
      { type: "signoff", boxes: [{ label: "Technician Signature" }, { label: "Client / Supervisor Signature" }] }
    ].filter(Boolean)
  };
  sendControlledPdf(res, model);
};

export const getInvoicePdf = (req, res) => {
  if (!assertDocumentRole(req, res, [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE, roles.CLIENT_VIEWER], "Role cannot view invoice documents.")) return;
  const doc = findInvoiceDoc(req.db, req.params.id);
  if (!doc) return res.status(404).json({ success: false, message: "Invoice not found." });
  if (!assertInvoiceAccess(req, res, doc)) return;

  if (doc.invoice.source === "pastel") return res.status(409).json({ success: false, code: "PASTEL_INVOICE", message: "This invoice was issued in Pastel. Open the Pastel copy. ORAC does not print its own version." });

  // Invoice guards - unchanged from the original controller.
  if (!doc.po || doc.po.status !== "verified" || !String(doc.po.po_reference || "").trim()) {
    return res.status(409).json({ success: false, message: "Invoice document blocked: no verified PO reference on file." });
  }
  if (doc.po.requires_amendment) {
    return res.status(409).json({ success: false, message: "Invoice document blocked: PO amendment is required." });
  }
  const evidenceErr = evaluateInvoiceDocumentEvidence(req.db, doc);
  if (evidenceErr) {
    return res.status(evidenceErr.status).json({ success: false, code: evidenceErr.code, message: evidenceErr.message });
  }

  const jobReference = doc.job?.dispatch_number || doc.job?.id;
  const invStatusLower = String(doc.invoice.status || "").toLowerCase();
  const isVoided = ["void", "voided"].includes(invStatusLower);
  const isPreviewMode = invStatusLower === "draft" || req.query?.preview === "true";
  const cur = doc.invoice.currency || doc.quote?.currency || "USD";
  const taxTotal = Number.isInteger(doc.invoice.tax_total_cents) ? fromCents(doc.invoice.tax_total_cents) : Number(doc.invoice.tax_amount ?? 0);
  const grandTotal = Number.isInteger(doc.invoice.grand_total_cents) ? fromCents(doc.invoice.grand_total_cents) : Number(doc.invoice.total_amount ?? 0);
  const lineRows = (doc.lines || []).map((l) => {
    const qty = Number(l.quantity ?? 0);
    const unitPrice = Number.isInteger(l.unit_price_cents) ? fromCents(l.unit_price_cents) : Number(l.unit_price ?? 0);
    const disc = Number.isInteger(l.discount_cents) ? fromCents(l.discount_cents) : Number(l.discount_amount ?? 0);
    const excl = Number.isInteger(l.line_total_cents) ? fromCents(l.line_total_cents) : Number(l.line_total ?? Math.max(0, qty * unitPrice - disc));
    const tax = Number.isInteger(l.tax_cents) ? fromCents(l.tax_cents) : Number(l.tax_amount ?? 0);
    return [
      l.description || "",
      l.unit_of_measure || "each",
      String(qty),
      formatMoneyCurrency(unitPrice, cur),
      formatMoneyCurrency(disc, cur),
      formatMoneyCurrency(excl, cur),
      formatMoneyCurrency(tax, cur),
      formatMoneyCurrency(excl + tax, cur)
    ];
  });
  const INVOICE_COLUMNS = [
    { label: "Description", weight: 2.3 },
    { label: "Unit", weight: 0.7 },
    { label: "Qty", weight: 0.7, align: "right" },
    { label: "Unit Price", weight: 1.1, align: "right" },
    { label: "Disc.", weight: 0.8, align: "right" },
    { label: "Excl. Tax", weight: 1.1, align: "right" },
    { label: "Tax", weight: 0.9, align: "right" },
    { label: "Incl. Tax", weight: 1.1, align: "right" }
  ];
  const supplierTax = doc.company_profile?.tax_registration || doc.company_profile?.tin || doc.company_profile?.vat_number || null;
  const paymentInstr = doc.company_profile?.payment_instructions || null;
  const clientTax = doc.client?.tax_number || doc.client?.vat_number || doc.client?.tin || null;

  const delSummary = formatDeliveryRefsSummary(doc.verifiedDeliveries, doc.lines);
  const model = {
    documentType: isPreviewMode ? "INVOICE_PREVIEW" : "INVOICE",
    documentTypeLabel: isPreviewMode ? "Invoice Preview (Not For Payment)" : "Invoice",
    documentNumber: doc.invoice.invoice_number || null,
    status: doc.invoice.status || "Unknown",
    watermark: isPreviewMode ? "PREVIEW - NOT FOR PAYMENT" : null,
    company: companyFromProfile(doc.company_profile),
    generatedAtLabel: "Generated",
    generatedAt: humanizeTimestamp(new Date().toISOString()),
    controlledNote: CONTROLLED_NOTE,
    headerMeta: [
      {
        label: "Invoice Date",
        value: humanizeTimestamp(doc.invoice.issued_at || doc.invoice.created_at || doc.invoice.generated_at) || "Not recorded",
        placeholder: !(doc.invoice.issued_at || doc.invoice.created_at || doc.invoice.generated_at)
      },
      {
        label: "Due Date",
        value: humanizeTimestamp(doc.invoice.due_date) || "Not recorded",
        placeholder: !doc.invoice.due_date
      },
      { label: "Client", value: doc.client?.name ? `${doc.client.name}${doc.client.account_code ? ` (${doc.client.account_code})` : ""}` : "Not recorded", placeholder: !doc.client?.name },
      { label: "PO Reference", value: doc.po.po_reference },
      { label: "Currency", value: cur },
      { label: "Billing Site", ...hierarchyValue(doc.hierarchy) }
    ],
    sections: [
      {
        type: "keyvalue",
        heading: "References & Registration",
        items: [
          { label: "Job Reference", ...refValue(jobReference, "Not") },
          { label: "Quote Ref", ...refValue(doc.quote ? `${doc.quote.quote_number} (rev ${doc.quote.revision_number ?? 0})` : null, "Not linked") },
          ...(delSummary.deliveryNumbersText ? [{ label: "Delivery Note Ref", value: delSummary.deliveryNumbersText }] : []),
          ...(delSummary.podRefsText ? [{ label: "Verified POD Ref", value: delSummary.podRefsText }] : []),
          ...(delSummary.podAttachmentsText ? [{ label: "Attached POD Proof", value: delSummary.podAttachmentsText }] : []),
          { label: "Supplier Tax ID", ...refValue(supplierTax, "Tax ID incomplete") },
          { label: "Client Tax ID", ...refValue(clientTax, "Not recorded") }
        ]
      },
      {
        type: "table",
        heading: "Line Items",
        columns: INVOICE_COLUMNS,
        rows: lineRows,
        emptyMessage: "No invoice lines recorded.",
        totalsRow: [null, null, null, null, null, "Total Due", formatMoneyCurrency(taxTotal, cur), formatMoneyCurrency(grandTotal, cur)]
      },
      {
        type: "paragraph",
        heading: "Payment Terms & Instructions",
        text: paymentInstr || "Not recorded in this system. Refer to the governing purchase order or Finance-approved payment instructions.",
        placeholder: !paymentInstr
      },
      isVoided ? { type: "notice", tone: "danger", text: "VOIDED" } : null
    ].filter(Boolean)
  };
  sendControlledPdf(res, model);
};

export const getPoDocumentPdf = (req, res) => {
  if (!assertDocumentRole(req, res, [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE, roles.OPERATIONS, roles.CLIENT_VIEWER], "Role cannot view PO documents.")) return;
  const doc = findPoDoc(req.db, req.params.id);
  if (!doc) return res.status(404).json({ success: false, message: "Purchase order not found." });
  if (!assertPoAccess(req, res, doc)) return;

  const model = {
    documentType: "PURCHASE_ORDER",
    documentTypeLabel: "Purchase Order",
    documentNumber: doc.po.po_reference || null,
    status: doc.po.status || "Unknown",
    company: companyFromProfile(doc.company_profile),
    generatedAtLabel: "Generated",
    generatedAt: humanizeTimestamp(new Date().toISOString()),
    controlledNote: CONTROLLED_NOTE,
    headerMeta: [
      { label: "Quote Number", ...refValue(doc.quote?.quote_number, "Not linked") },
      { label: "Client", ...clientValue(doc.client) },
      { label: "PO Amount", value: formatCurrency(doc.po.po_amount) }
    ],
    sections: [
      {
        type: "keyvalue",
        heading: "Amendment Status",
        items: [{ label: "Amendment Required", value: doc.po.requires_amendment ? "YES" : "No" }]
      }
    ]
  };
  sendControlledPdf(res, model);
};
