import { requirePermission } from "../permissions.js";
import { getActor } from "./coreController.js";
import {
  listPastelBatchesOverview, previewPastelImportBatch,
  updatePastelMappingConfig,
  createPastelExportBatch,
  reconcilePastelExportBatch,
  SAGE_PARTNER_HEADER_COLUMNS,
  SAGE_PARTNER_DETAIL_COLUMNS,
  SAGE_PARTNER_FORMAT_VERSION
} from "../pastelBatchExport.js";

function handleError(res, err) {
  return res.status(err.status || 400).json({
    success: false,
    ...(err.code ? { code: err.code } : {}),
    message: err.message || "Pastel batch request failed.",
    ...(err.details ? { details: err.details } : {})
  });
}

export function getPastelBatches(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "exportPastel");
  try {
    const overview = listPastelBatchesOverview(req.db, req.query?.mode);
    return res.json({
      success: true,
      data: {
        ...overview,
        positional_contract: {
          edition: "Sage 50cloud Pastel Partner Header/Detail CSV Batch",
          header_columns: SAGE_PARTNER_HEADER_COLUMNS,
          detail_columns: SAGE_PARTNER_DETAIL_COLUMNS
        }
      }
    });
  } catch (err) {
    return handleError(res, err);
  }
}

export function updatePastelMappings(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "exportPastel");
  try {
    if (["home_currency", "gl_accounts", "tax_codes", "tax_rates", "customer_terms"].some((field) => req.body?.[field] !== undefined)) {
      requirePermission(actor, "manageCompanyProfile");
    }
    const updated = updatePastelMappingConfig(req.db, req.store, actor, req.body);
    return res.json({ success: true, data: updated });
  } catch (err) {
    return handleError(res, err);
  }
}

export function checkPastelBatch(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "exportPastel");
  try {
    return res.json({ success: true, data: previewPastelImportBatch(req.db, req.body) });
  } catch (err) {
    return handleError(res, err);
  }
}

export function createPastelBatch(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "exportPastel");
  try {
    const result = createPastelExportBatch(req.db, req.store, actor, req.body);
    const statusCode = result.idempotent_replay ? 200 : 201;
    const { positional_csv, ...safeBatch } = result.batch;
    return res.status(statusCode).json({
      success: true,
      ...(result.idempotent_replay ? { idempotent_replay: true } : {}),
      data: {
        ...safeBatch,
        positional_row_count: String(positional_csv || "").split("\n").filter(Boolean).length
      }
    });
  } catch (err) {
    return handleError(res, err);
  }
}

export function downloadPastelBatchCsv(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "exportPastel");
  const batch = (req.db.pastel_export_batches || []).find((item) => item.id === req.params.id);
  if (!batch) {
    return res.status(404).json({ success: false, code: "PASTEL_BATCH_NOT_FOUND", message: "Pastel export batch not found." });
  }
  if (batch.format_version !== SAGE_PARTNER_FORMAT_VERSION) {
    return res.status(409).json({
      success: false,
      code: "PASTEL_BATCH_FORMAT_SUPERSEDED",
      message: "This export used an older format. Check the Sage register for an existing import and verify the payment due date. Only replace a file after confirming it was never imported."
    });
  }
  req.store.audit(req.db, actor, "pastel_export_batch", batch.id, "PASTEL_POSITIONAL_BATCH_DOWNLOADED", null, {
    orac_reference: batch.orac_reference,
    mode: batch.mode,
    status: batch.status,
    posted: Boolean(batch.posted),
    sha256: batch.sha256
  });
  res.header("Content-Type", "text/csv; charset=utf-8");
  res.header("Content-Disposition", `attachment; filename=${batch.orac_reference.toLowerCase()}-sage-partner.csv`);
  return res.send(batch.positional_csv || "");
}

export function reconcilePastelBatch(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "reconcilePastelBatches");
  try {
    const updated = reconcilePastelExportBatch(req.db, req.store, actor, req.params.id, req.body);
    const { positional_csv, ...safeBatch } = updated;
    return res.json({ success: true, data: safeBatch });
  } catch (err) {
    return handleError(res, err);
  }
}
