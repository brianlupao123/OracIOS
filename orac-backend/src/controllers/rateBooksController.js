import { requirePermission } from "../permissions.js";
import { getActor } from "./coreController.js";
import {
  createRateBookDraft,
  reviewRateBookVersion,
  publishRateBookVersion,
  listVisibleRateBooks,
  resolvePublishedRateEntry,
  commercialPolicyVerificationSummary
} from "../rateBooks.js";
import { readPriceList } from "../importers/priceListImport.js";

function handleError(res, err) {
  return res.status(err.status || 400).json({
    success: false,
    ...(err.code ? { code: err.code } : {}),
    message: err.message || "Rate book request failed.",
    ...(err.details ? { details: err.details } : {})
  });
}

export function listRateBooks(req, res) {
  const actor = getActor(req);
  try {
    const items = listVisibleRateBooks(req.db, actor, {
      book_kind: req.query?.book_kind,
      status: req.query?.status,
      client_id: req.query?.client_id
    });
    return res.json({ success: true, data: items });
  } catch (err) {
    return handleError(res, err);
  }
}

export function resolveCommercialRate(req, res) {
  const actor = getActor(req);
  try {
    const bookKind = String(req.query?.book_kind || "commercial_selling").trim();
    if (bookKind === "commercial_selling") {
      requirePermission(actor, "viewCommercialRateBooks");
    } else {
      requirePermission(actor, "viewInternalCostBooks");
    }
    const resolved = resolvePublishedRateEntry(req.db, {
      book_kind: bookKind,
      client_id: req.query?.client_id || null,
      item_key: req.query?.item_key || "",
      as_of_date: req.query?.as_of_date || ""
    });
    return res.json({ success: true, data: resolved });
  } catch (err) {
    return handleError(res, err);
  }
}

export function getCommercialPolicyVerification(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "viewCommercialRateBooks");
  return res.json({ success: true, data: commercialPolicyVerificationSummary() });
}

// Reads a CSV price list and says what would be saved. Saving is a separate step (createRateBook).
export function previewPriceList(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "manageRateBooks");
  try {
    return res.json({ success: true, data: readPriceList(req.body?.csv_content) });
  } catch (err) {
    return handleError(res, err);
  }
}

export function createRateBook(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "manageRateBooks");
  try {
    const record = createRateBookDraft(req.db, req.store, actor, req.body);
    return res.status(201).json({ success: true, data: record });
  } catch (err) {
    return handleError(res, err);
  }
}

export function reviewRateBook(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "manageRateBooks");
  try {
    const record = reviewRateBookVersion(req.db, req.store, actor, req.params.id, {
      notes: req.body?.notes || ""
    });
    return res.json({ success: true, data: record });
  } catch (err) {
    return handleError(res, err);
  }
}

export function publishRateBook(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "manageRateBooks");
  try {
    const record = publishRateBookVersion(req.db, req.store, actor, req.params.id, {
      notes: req.body?.notes || ""
    });
    return res.json({ success: true, data: record });
  } catch (err) {
    return handleError(res, err);
  }
}
