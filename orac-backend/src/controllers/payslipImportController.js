import {
  payslipBatchStatus, preparePayslipBatch, recordPayslipBatch, savedPayslipSnapshotIsCurrent, summarizePayslipBatch
} from "../payslipImport.js";
import { requirePermission } from "../permissions.js";

function financeActor(req, res, permission) {
  res.set("Cache-Control", "no-store");
  const actor = req.db.users.find((user) => user.id === req.user?.id);
  requirePermission(actor, permission);
  return actor;
}

function invalidBatch(res, issues) {
  return res.status(422).json({
    success: false,
    message: "Correct the payroll batch and preview it again.",
    issues
  });
}

export function previewPayslipImport(req, res) {
  financeActor(req, res, "previewPayslipImport");
  const result = preparePayslipBatch(req.body, req.db.users);
  if (result.issues) return invalidBatch(res, result.issues);

  return res.json({ success: true, data: {
    period_start: result.batch.period_start,
    period_end: result.batch.period_end,
    currency: result.batch.currency,
    row_count: result.batch.rows.length,
    totals: result.batch.control_totals,
    preview_hash: result.hash
  } });
}

export function savePayslipImport(req, res) {
  const actor = financeActor(req, res, "stagePayslipImport");
  const result = preparePayslipBatch(req.body?.batch, req.db.users);
  if (result.issues) return invalidBatch(res, result.issues);
  if (req.body.preview_hash !== result.hash) {
    return res.status(409).json({
      success: false,
      code: "PAYROLL_PREVIEW_CHANGED",
      message: "Preview this batch again before saving it. The file or worker mapping has changed."
    });
  }

  const batches = req.db.payslip_import_batches ??= [];
  const saved = recordPayslipBatch(batches, result, actor.id);
  if (saved.conflict) return res.status(409).json({ success: false, ...saved.conflict });
  if (saved.created) {
    req.store.audit(req.db, actor, "payslip_import_batch", saved.record.id, "PAYSLIP_BATCH_STAGED", null, {
      source_revision: saved.record.source_revision,
      row_count: saved.record.rows.length,
      supersedes_id: saved.record.supersedes_id
    });
  }

  return res.status(saved.created ? 201 : 200).json({
    success: true,
    data: summarizePayslipBatch(saved.record, batches)
  });
}

export function listPayslipImports(req, res) {
  financeActor(req, res, "stagePayslipImport");
  const batches = req.db.payslip_import_batches || [];
  const recent = batches.slice(-50).reverse().map((record) => summarizePayslipBatch(record, batches));
  return res.json({ success: true, data: recent });
}

function findBatch(req, res, permission, action) {
  const actor = financeActor(req, res, permission);
  const batches = req.db.payslip_import_batches || [];
  const record = batches.find((item) => item.id === req.params.id);
  if (!record) return res.status(404).json({ success: false, message: "Payroll batch not found." });
  return action(actor, record, batches);
}

export function getPayslipImport(req, res) {
  return findBatch(req, res, "approvePayslipImport", (actor, record, batches) => {
    const summary = summarizePayslipBatch(record, batches);
    return res.json({ success: true, data: {
      ...summary,
      reviewed_hash: record.preview_hash,
      can_approve: summary.status === "pending_review" && record.staged_by !== actor.id,
      totals: record.control_totals,
      rows: record.rows.map(({ employee_code, gross_minor, deductions_minor, net_minor }) => ({
        employee_code, gross_minor, deductions_minor, net_minor
      }))
    } });
  });
}

export function approvePayslipImport(req, res) {
  return findBatch(req, res, "approvePayslipImport", (actor, record, batches) => {
    if (actor.id === record.staged_by) {
      return res.status(403).json({
        success: false, code: "PAYROLL_SELF_APPROVAL", message: "A second Finance user must approve this batch."
      });
    }
    const status = payslipBatchStatus(record, batches);
    if (req.body?.reviewed_hash !== record.preview_hash || status === "superseded") {
      return res.status(409).json({
        success: false, code: "PAYROLL_REVIEW_CHANGED", message: "Open and review the current batch revision before approving."
      });
    }
    if (status === "approved") {
      return res.json({ success: true, data: summarizePayslipBatch(record, batches) });
    }
    if (!savedPayslipSnapshotIsCurrent(record, req.db.users)) {
      return res.status(409).json({
        success: false, code: "PAYROLL_WORKER_MAPPING_CHANGED",
        message: "The saved worker mapping no longer matches the register. Check the codes and save a new revision."
      });
    }

    record.status = "approved";
    record.approved_by = actor.id;
    record.approved_at = new Date().toISOString();
    req.store.audit(req.db, actor, "payslip_import_batch", record.id, "PAYSLIP_BATCH_APPROVED", null, {
      source_revision: record.source_revision, row_count: record.rows.length
    });
    return res.json({ success: true, data: summarizePayslipBatch(record, batches) });
  });
}
