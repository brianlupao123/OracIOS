/**
 * Documents & Reports Module Routes — Document data, PDFs, reports, job tracker
 */
import { Router } from "express";
import { getQuoteDocument, getDispatchDocument, getWorksheetDocument, getInvoiceDocument, getPoDocument, getQuotePdf, getJobCardPdf, getWorksheetPdf, getInvoicePdf, getPoDocumentPdf } from "../../controllers/documentController.js";
import { getDailyTaskReport, getInvoiceReadySummary, getClientCompletionRecord } from "../../controllers/operationalDocumentsController.js";
import { getPipelineReport, getPoComplianceReport, getDispatchReport, getWorksheetReport, getInvoiceReadyReport, getVarianceReport, getTechnicianPayrollReport, exportTechnicianPayrollPastel } from "../../controllers/reportsController.js";
import { getJobTracker } from "../../controllers/jobTrackerController.js";
import { getInvoicePackPdf } from "../../controllers/invoicePackController.js";
import { getDailyTimesheetDocument } from "../../controllers/dailyTimesheetController.js";
import { getContractorLogDocument } from "../../controllers/contractorLogController.js";
import { getWorksheetRegisterDocument } from "../../controllers/worksheetRegisterController.js";
import {
  getInvoiceReadinessPackDocument,
  getInvoiceReadinessPackPdf,
  getInvoicePreviewDocument,
  getInvoicePreviewPdf,
  getOrderAcknowledgmentDocument,
  getOrderAcknowledgmentPdf,
  getDeliveryNoteDocument,
  getDeliveryNotePdf,
  getFinanceSchedulePdf
} from "../../controllers/wave2DocumentsController.js";
import {
  getClientStatementDocument,
  getClientStatementPdf,
  getPaymentReceiptDocument,
  getPaymentReceiptPdf,
  getCreditNoteDocument,
  getCreditNotePdf
} from "../../controllers/financeSettlementDocumentsController.js";

import {
  getPurchaseRequisitionDocument,
  getPurchaseRequisitionPdf,
  getSupplierPoDocument,
  getSupplierPoPdf,
  getGoodsReceivedNoteDocument,
  getGoodsReceivedNotePdf,
  getStoreIssueVoucherDocument,
  getStoreIssueVoucherPdf,
  getVehicleDispatchDocument,
  getVehicleDispatchPdf,
  getMaintenanceRequestDocument,
  getMaintenanceRequestPdf,
  getFleetComplianceReportDocument,
  getFleetComplianceReportPdf,
  getPpeChecklistDocument,
  getPpeChecklistPdf,
  getToolboxTalkDocument,
  getToolboxTalkPdf,
  getJsaRecordDocument,
  getJsaRecordPdf,
  getQualityInspectionDocument,
  getQualityInspectionPdf,
  getHseIncidentDocument,
  getHseIncidentPdf,
  getArtisanComplianceDocument,
  getArtisanCompliancePdf,
  getLeaveRequestDocument,
  getLeaveRequestPdf
} from "../../controllers/specialistDocumentsController.js";
import { getStaffIdCardData } from "../../controllers/staffIdCardController.js";

import {
  approvePayslipImport, getPayslipImport, listPayslipImports, previewPayslipImport, savePayslipImport
} from "../../controllers/payslipImportController.js";

import { getOwnPayslipPassword, getOwnPayslipPdf, issueOwnPayslip, listOwnPayslips } from "../../controllers/ownPayslipsController.js";

import { payslipEmail } from "../../controllers/payslipEmailController.js";

import { listPayslipDeliveries, reconcilePayslipDelivery } from "../../controllers/payslipEmailReconciliationController.js";

const documentsRouter = Router();

// Document Data endpoints
documentsRouter.get("/document-data/quotes/:id", getQuoteDocument);
documentsRouter.get("/document-data/dispatch_cards/:id", getDispatchDocument);
documentsRouter.get("/document-data/field_worksheets/:id", getWorksheetDocument);
documentsRouter.get("/document-data/invoices/:id", getInvoiceDocument);
documentsRouter.get("/document-data/purchase_orders/:id", getPoDocument);
documentsRouter.get("/document-data/invoice-readiness-pack/:id", getInvoiceReadinessPackDocument);
documentsRouter.get("/document-data/invoice-previews/:id", getInvoicePreviewDocument);
documentsRouter.get("/document-data/order-acknowledgments/:id", getOrderAcknowledgmentDocument);
documentsRouter.get("/document-data/delivery-notes/:id", getDeliveryNoteDocument);
documentsRouter.get("/document-data/client-statements/:id", getClientStatementDocument);
documentsRouter.get("/document-data/payment-receipts/:id", getPaymentReceiptDocument);
documentsRouter.get("/document-data/credit-notes/:id", getCreditNoteDocument);
documentsRouter.get("/document-data/daily-task-report", getDailyTaskReport);
documentsRouter.get("/document-data/invoice-ready-summary", getInvoiceReadySummary);
documentsRouter.get("/document-data/client-completion/:id", getClientCompletionRecord);
documentsRouter.get("/document-data/daily_timesheets/:id", getDailyTimesheetDocument);
documentsRouter.get("/document-data/contractor_log_sheets/:id", getContractorLogDocument);
documentsRouter.get("/document-data/worksheet_registers/:id", getWorksheetRegisterDocument);
documentsRouter.get("/document-data/procurement-requisitions/:id", getPurchaseRequisitionDocument);
documentsRouter.get("/document-data/supplier-pos/:id", getSupplierPoDocument);
documentsRouter.get("/document-data/goods-received-notes/:id", getGoodsReceivedNoteDocument);
documentsRouter.get("/document-data/store-issue-vouchers/:id", getStoreIssueVoucherDocument);
documentsRouter.get("/document-data/vehicle-dispatches/:id", getVehicleDispatchDocument);
documentsRouter.get("/document-data/maintenance-requests/:id", getMaintenanceRequestDocument);
documentsRouter.get("/document-data/fleet-compliance-report", getFleetComplianceReportDocument);
documentsRouter.get("/document-data/ppe-checklists/:id", getPpeChecklistDocument);
documentsRouter.get("/document-data/toolbox-talks/:id", getToolboxTalkDocument);
documentsRouter.get("/document-data/jsa-records/:id", getJsaRecordDocument);
documentsRouter.get("/document-data/quality-inspections/:id", getQualityInspectionDocument);
documentsRouter.get("/document-data/hse-incidents/:id", getHseIncidentDocument);
documentsRouter.get("/document-data/artisan-compliance/:userId", getArtisanComplianceDocument);
documentsRouter.get("/document-data/leave-requests/:id", getLeaveRequestDocument);
documentsRouter.get("/document-data/staff-id-card/:id", getStaffIdCardData);

// PDF Documents
documentsRouter.get("/documents/quotes/:id.pdf", getQuotePdf);
documentsRouter.get("/documents/job-cards/:id.pdf", getJobCardPdf);
documentsRouter.get("/documents/worksheets/:id.pdf", getWorksheetPdf);
documentsRouter.get("/documents/invoices/:id.pdf", getInvoicePdf);
documentsRouter.get("/documents/purchase-orders/:id.pdf", getPoDocumentPdf);
documentsRouter.get("/documents/invoice-readiness-pack/:id.pdf", getInvoiceReadinessPackPdf);
documentsRouter.get("/documents/invoice-previews/:id.pdf", getInvoicePreviewPdf);
documentsRouter.get("/documents/order-acknowledgments/:id.pdf", getOrderAcknowledgmentPdf);
documentsRouter.get("/documents/delivery-notes/:id.pdf", getDeliveryNotePdf);
documentsRouter.get("/documents/client-statements/:id.pdf", getClientStatementPdf);
documentsRouter.get("/documents/invoice-packs/:id.pdf", getInvoicePackPdf);
documentsRouter.get("/documents/payment-receipts/:id.pdf", getPaymentReceiptPdf);
documentsRouter.get("/documents/credit-notes/:id.pdf", getCreditNotePdf);
documentsRouter.get("/documents/finance-schedule.pdf", getFinanceSchedulePdf);
documentsRouter.get("/documents/procurement-requisitions/:id.pdf", getPurchaseRequisitionPdf);
documentsRouter.get("/documents/supplier-pos/:id.pdf", getSupplierPoPdf);
documentsRouter.get("/documents/goods-received-notes/:id.pdf", getGoodsReceivedNotePdf);
documentsRouter.get("/documents/store-issue-vouchers/:id.pdf", getStoreIssueVoucherPdf);
documentsRouter.get("/documents/vehicle-dispatches/:id.pdf", getVehicleDispatchPdf);
documentsRouter.get("/documents/maintenance-requests/:id.pdf", getMaintenanceRequestPdf);
documentsRouter.get("/documents/fleet-compliance-report.pdf", getFleetComplianceReportPdf);
documentsRouter.get("/documents/ppe-checklists/:id.pdf", getPpeChecklistPdf);
documentsRouter.get("/documents/toolbox-talks/:id.pdf", getToolboxTalkPdf);
documentsRouter.get("/documents/jsa-records/:id.pdf", getJsaRecordPdf);
documentsRouter.get("/documents/quality-inspections/:id.pdf", getQualityInspectionPdf);
documentsRouter.get("/documents/hse-incidents/:id.pdf", getHseIncidentPdf);
documentsRouter.get("/documents/artisan-compliance/:userId.pdf", getArtisanCompliancePdf);
documentsRouter.get("/documents/leave-requests/:id.pdf", getLeaveRequestPdf);

// Reports
documentsRouter.get("/job-tracker", getJobTracker);
documentsRouter.get("/reports/pipeline", getPipelineReport);
documentsRouter.get("/reports/po-compliance", getPoComplianceReport);
documentsRouter.get("/reports/dispatch", getDispatchReport);
documentsRouter.get("/reports/worksheets", getWorksheetReport);
documentsRouter.get("/reports/invoice-ready", getInvoiceReadyReport);
documentsRouter.get("/reports/variance", getVarianceReport);
documentsRouter.get("/reports/technician-payroll", getTechnicianPayrollReport);
documentsRouter.get("/exports/pastel-payroll.csv", exportTechnicianPayrollPastel);

documentsRouter.get("/imports/payslips", listPayslipImports);
documentsRouter.post("/imports/payslips/preview", previewPayslipImport);
documentsRouter.post("/imports/payslips", savePayslipImport);
documentsRouter.get("/imports/payslips/:id", getPayslipImport);
documentsRouter.post("/imports/payslips/:id/approve", approvePayslipImport);

documentsRouter.get("/payroll/my-payslips", listOwnPayslips);
documentsRouter.get("/payroll/my-payslips/email", payslipEmail.status);
documentsRouter.get("/payroll/payslip-deliveries", listPayslipDeliveries);
documentsRouter.post("/payroll/payslip-deliveries/:id/reconcile", reconcilePayslipDelivery);
documentsRouter.post("/payroll/my-payslips/email/request", payslipEmail.requestCode);
documentsRouter.post("/payroll/my-payslips/email/verify", payslipEmail.verifyCode);
documentsRouter.post("/payroll/my-payslips/:id/email", payslipEmail.send);
documentsRouter.post("/payroll/my-payslips/:id/issue", issueOwnPayslip);
documentsRouter.get("/payroll/my-payslips/:id/password", getOwnPayslipPassword);
documentsRouter.get("/documents/payslips/:id.pdf", getOwnPayslipPdf);

export default documentsRouter;
