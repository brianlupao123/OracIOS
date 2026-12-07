import { roles } from "../permissions.js";
import { generateControlledPdf } from "../pdfGenerator.js";
import {
  buildPurchaseRequisitionData,
  buildPurchaseRequisitionPdfModel,
  buildSupplierPoData,
  buildSupplierPoPdfModel,
  buildGoodsReceivedNoteData,
  buildGoodsReceivedNotePdfModel,
  buildStoreIssueVoucherData,
  buildStoreIssueVoucherPdfModel,
  buildVehicleDispatchData,
  buildVehicleDispatchPdfModel,
  buildMaintenanceRequestData,
  buildMaintenanceRequestPdfModel,
  buildFleetComplianceReportData,
  buildFleetComplianceReportPdfModel,
  buildPpeChecklistData,
  buildPpeChecklistPdfModel,
  buildToolboxTalkData,
  buildToolboxTalkPdfModel,
  buildJsaRecordData,
  buildJsaRecordPdfModel,
  buildQualityInspectionData,
  buildQualityInspectionPdfModel,
  buildHseIncidentData,
  buildHseIncidentPdfModel,
  buildArtisanComplianceData,
  buildArtisanCompliancePdfModel,
  buildLeaveRequestData,
  buildLeaveRequestPdfModel
} from "../specialistDocuments.js";

function getActor(req) {
  return req.user?.id ? (req.db?.users || []).find((u) => u.id === req.user.id) : null;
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
  return actor;
}

function sendSpecialistPdf(res, model, filenameBase) {
  const safeName = String(filenameBase || model.documentNumber || "document")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "document";
  const pdf = generateControlledPdf(model);
  res.setHeader("Content-Disposition", `attachment; filename="${safeName}.pdf"`);
  return res.type("application/pdf").send(pdf);
}

function createEntityDocumentHandlers({
  allowedRoles,
  roleError,
  notFoundMessage,
  preLookupCheck,
  buildData,
  scopeCheck,
  buildPdfModel,
  filenamePrefix
}) {
  function resolveAuthorizedData(req, res) {
    const actor = assertRole(req, res, allowedRoles, roleError);
    if (!actor) return null;
    if (preLookupCheck && !preLookupCheck(req, res, actor)) return null;

    const data = buildData(req.db, req.params, actor, req.query);
    if (scopeCheck && actor.role === roles.TECHNICIAN && (!data || !scopeCheck(actor, data))) {
      deny(res, "You do not have access to this document.");
      return null;
    }
    if (!data) {
      res.status(404).json({ success: false, message: notFoundMessage });
      return null;
    }

    return data;
  }

  return {
    getData(req, res) {
      const data = resolveAuthorizedData(req, res);
      if (!data) return;
      return res.json({ success: true, data });
    },
    getPdf(req, res) {
      const data = resolveAuthorizedData(req, res);
      if (!data) return;
      const model = buildPdfModel(data);
      return sendSpecialistPdf(res, model, `${filenamePrefix}-${data.documentNumber || data.pr_number || data.po_number || data.grn_number || data.siv_number || data.trip_number || data.checklist_number || data.talk_number || data.incident_number || data.id || data.user_id}`);
    }
  };
}

// ---------------------------------------------------------------------------
// 1. Procurement & Stores
// ---------------------------------------------------------------------------

const prHandlers = createEntityDocumentHandlers({
  allowedRoles: [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE, roles.OPERATIONS, roles.PROCUREMENT, roles.SUPERVISOR],
  roleError: "Role cannot access purchase requisition documents.",
  notFoundMessage: "Purchase requisition not found.",
  buildData: (db, params) => buildPurchaseRequisitionData(db, params.id),
  buildPdfModel: buildPurchaseRequisitionPdfModel,
  filenamePrefix: "purchase-requisition"
});

const supplierPoHandlers = createEntityDocumentHandlers({
  allowedRoles: [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE, roles.OPERATIONS, roles.PROCUREMENT],
  roleError: "Role cannot access supplier purchase order documents.",
  notFoundMessage: "Supplier purchase order not found.",
  buildData: (db, params) => buildSupplierPoData(db, params.id),
  buildPdfModel: buildSupplierPoPdfModel,
  filenamePrefix: "supplier-po"
});

const grnHandlers = createEntityDocumentHandlers({
  allowedRoles: [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE, roles.OPERATIONS, roles.PROCUREMENT, roles.SUPERVISOR],
  roleError: "Role cannot access goods received note documents.",
  notFoundMessage: "Goods received note not found.",
  buildData: (db, params) => buildGoodsReceivedNoteData(db, params.id),
  buildPdfModel: buildGoodsReceivedNotePdfModel,
  filenamePrefix: "goods-received-note"
});

const VALUATION_ROLES = [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE, roles.PROCUREMENT];

const sivHandlers = createEntityDocumentHandlers({
  allowedRoles: [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE, roles.OPERATIONS, roles.PROCUREMENT, roles.SUPERVISOR, roles.TECHNICIAN],
  roleError: "Role cannot access store issue voucher documents.",
  notFoundMessage: "Store issue voucher not found.",
  buildData: (db, params, actor) =>
    buildStoreIssueVoucherData(db, params.id, { includeValuation: VALUATION_ROLES.includes(actor.role) }),
  scopeCheck: (actor, data) => !(actor.role === roles.TECHNICIAN && data.technician_id !== actor.id && data.requested_by !== actor.id),
  buildPdfModel: buildStoreIssueVoucherPdfModel,
  filenamePrefix: "store-issue-voucher"
});

// ---------------------------------------------------------------------------
// 2. Fleet & Facilities
// ---------------------------------------------------------------------------

const FUEL_COST_ROLES = [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE, roles.FLEET];

const vehicleDispatchHandlers = createEntityDocumentHandlers({
  allowedRoles: [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.SUPERVISOR, roles.FLEET, roles.TECHNICIAN],
  roleError: "Role cannot access vehicle dispatch trip documents.",
  notFoundMessage: "Vehicle dispatch trip record not found.",
  buildData: (db, params, actor) =>
    buildVehicleDispatchData(db, params.id, { includeFuelCost: FUEL_COST_ROLES.includes(actor.role) }),
  scopeCheck: (actor, data) => !(actor.role === roles.TECHNICIAN && data.driver_id !== actor.id),
  buildPdfModel: buildVehicleDispatchPdfModel,
  filenamePrefix: "vehicle-dispatch"
});

const maintenanceRequestHandlers = createEntityDocumentHandlers({
  allowedRoles: [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.SUPERVISOR, roles.FLEET],
  roleError: "Role cannot access maintenance job card documents.",
  notFoundMessage: "Maintenance request not found.",
  buildData: (db, params) => buildMaintenanceRequestData(db, params.id),
  buildPdfModel: buildMaintenanceRequestPdfModel,
  filenamePrefix: "maintenance-job-card"
});

const FLEET_COMPLIANCE_ROLES = [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.FLEET];

export function getFleetComplianceReportDocument(req, res) {
  if (!assertRole(req, res, FLEET_COMPLIANCE_ROLES, "Role cannot access fleet compliance report.")) return;
  const data = buildFleetComplianceReportData(req.db, req.query || {});
  return res.json({ success: true, data });
}

export function getFleetComplianceReportPdf(req, res) {
  if (!assertRole(req, res, FLEET_COMPLIANCE_ROLES, "Role cannot access fleet compliance report.")) return;
  const data = buildFleetComplianceReportData(req.db, req.query || {});
  return sendSpecialistPdf(res, buildFleetComplianceReportPdfModel(data), "fleet-compliance-report");
}

// ---------------------------------------------------------------------------
// 3. HSE & Quality
// ---------------------------------------------------------------------------

const ppeHandlers = createEntityDocumentHandlers({
  allowedRoles: [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.SUPERVISOR, roles.HSE, roles.TECHNICIAN],
  roleError: "Role cannot access pre-dispatch PPE checklist documents.",
  notFoundMessage: "PPE checklist not found.",
  buildData: (db, params) => buildPpeChecklistData(db, params.id),
  scopeCheck: (actor, data) => !(actor.role === roles.TECHNICIAN && data.technician_id !== actor.id),
  buildPdfModel: buildPpeChecklistPdfModel,
  filenamePrefix: "ppe-checklist"
});

const toolboxTalkHandlers = createEntityDocumentHandlers({
  allowedRoles: [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.SUPERVISOR, roles.HSE],
  roleError: "Role cannot access toolbox talk documents.",
  notFoundMessage: "Toolbox talk record not found.",
  buildData: (db, params) => buildToolboxTalkData(db, params.id),
  buildPdfModel: buildToolboxTalkPdfModel,
  filenamePrefix: "toolbox-talk"
});

const jsaHandlers = createEntityDocumentHandlers({
  allowedRoles: [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.SUPERVISOR, roles.HSE],
  roleError: "Role cannot access Job Safety Analysis (JSA) documents.",
  notFoundMessage: "JSA record not found.",
  buildData: (db, params) => buildJsaRecordData(db, params.id),
  buildPdfModel: buildJsaRecordPdfModel,
  filenamePrefix: "jsa-risk-assessment"
});

const qualityInspectionHandlers = createEntityDocumentHandlers({
  allowedRoles: [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.SUPERVISOR, roles.HSE],
  roleError: "Role cannot access quality inspection documents.",
  notFoundMessage: "Quality inspection not found.",
  buildData: (db, params) => buildQualityInspectionData(db, params.id),
  buildPdfModel: buildQualityInspectionPdfModel,
  filenamePrefix: "quality-inspection"
});

const hseIncidentHandlers = createEntityDocumentHandlers({
  allowedRoles: [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.SUPERVISOR, roles.HSE, roles.TECHNICIAN],
  roleError: "Role cannot access HSE incident report documents.",
  notFoundMessage: "HSE incident report not found.",
  buildData: (db, params) => buildHseIncidentData(db, params.id),
  scopeCheck: (actor, data) => !(actor.role === roles.TECHNICIAN && data.reported_by !== actor.id),
  buildPdfModel: buildHseIncidentPdfModel,
  filenamePrefix: "hse-incident-report"
});

// ---------------------------------------------------------------------------
// 4. HR & Artisan Compliance
// ---------------------------------------------------------------------------

const artisanComplianceHandlers = createEntityDocumentHandlers({
  allowedRoles: [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.SUPERVISOR, roles.HSE, roles.HR, roles.TECHNICIAN],
  roleError: "Role cannot access artisan compliance dossiers.",
  notFoundMessage: "Artisan compliance record not found.",
  preLookupCheck: (req, res, actor) => {
    if (actor.role === roles.TECHNICIAN && req.params.userId !== actor.id) {
      deny(res, "Technicians may only access their own compliance dossier.");
      return false;
    }
    return true;
  },
  buildData: (db, params) => buildArtisanComplianceData(db, params.userId),
  buildPdfModel: buildArtisanCompliancePdfModel,
  filenamePrefix: "artisan-compliance"
});

const MEDICAL_REF_ROLES = [roles.ADMIN, roles.MANAGEMENT, roles.HR];

const leaveRequestHandlers = createEntityDocumentHandlers({
  allowedRoles: [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.SUPERVISOR, roles.HR, roles.TECHNICIAN],
  roleError: "Role cannot access leave request records.",
  notFoundMessage: "Leave request not found.",
  buildData: (db, params, actor) => {
    const raw = (db.leave_requests || []).find((r) => r.id === params.id);
    const includeMedicalRef = raw
      ? (raw.user_id === actor.id || MEDICAL_REF_ROLES.includes(actor.role))
      : false;
    return buildLeaveRequestData(db, params.id, { includeMedicalRef });
  },
  scopeCheck: (actor, data) => !(actor.role === roles.TECHNICIAN && data.user_id !== actor.id),
  buildPdfModel: buildLeaveRequestPdfModel,
  filenamePrefix: "leave-request"
});

export const getPurchaseRequisitionDocument = prHandlers.getData;
export const getPurchaseRequisitionPdf = prHandlers.getPdf;
export const getSupplierPoDocument = supplierPoHandlers.getData;
export const getSupplierPoPdf = supplierPoHandlers.getPdf;
export const getGoodsReceivedNoteDocument = grnHandlers.getData;
export const getGoodsReceivedNotePdf = grnHandlers.getPdf;
export const getStoreIssueVoucherDocument = sivHandlers.getData;
export const getStoreIssueVoucherPdf = sivHandlers.getPdf;

export const getVehicleDispatchDocument = vehicleDispatchHandlers.getData;
export const getVehicleDispatchPdf = vehicleDispatchHandlers.getPdf;
export const getMaintenanceRequestDocument = maintenanceRequestHandlers.getData;
export const getMaintenanceRequestPdf = maintenanceRequestHandlers.getPdf;

export const getPpeChecklistDocument = ppeHandlers.getData;
export const getPpeChecklistPdf = ppeHandlers.getPdf;
export const getToolboxTalkDocument = toolboxTalkHandlers.getData;
export const getToolboxTalkPdf = toolboxTalkHandlers.getPdf;
export const getJsaRecordDocument = jsaHandlers.getData;
export const getJsaRecordPdf = jsaHandlers.getPdf;
export const getQualityInspectionDocument = qualityInspectionHandlers.getData;
export const getQualityInspectionPdf = qualityInspectionHandlers.getPdf;
export const getHseIncidentDocument = hseIncidentHandlers.getData;
export const getHseIncidentPdf = hseIncidentHandlers.getPdf;

export const getArtisanComplianceDocument = artisanComplianceHandlers.getData;
export const getArtisanCompliancePdf = artisanComplianceHandlers.getPdf;
export const getLeaveRequestDocument = leaveRequestHandlers.getData;
export const getLeaveRequestPdf = leaveRequestHandlers.getPdf;
