import { requirePermission } from "../permissions.js";
import { getActor } from "./coreController.js";
import {
  listCustomerDeliveries,
  createCustomerDelivery,
  verifyCustomerDelivery,
  attachCustomerDeliveryProof,
  getCustomerDeliveryAttachment,
  correctCustomerDelivery,
  voidCustomerDelivery
} from "../customerDeliveries.js";

function handleError(res, err) {
  return res.status(err.status || 400).json({
    success: false,
    ...(err.code ? { code: err.code } : {}),
    message: err.message || "Customer delivery request failed.",
    ...(err.details ? { details: err.details } : {})
  });
}

export function getCustomerDeliveries(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "viewCustomerDeliveries");
  try {
    const items = listCustomerDeliveries(req.db, actor, {
      quotation_id: req.query?.quotation_id,
      dispatch_card_id: req.query?.dispatch_card_id,
      include_inactive: req.query?.include_inactive
    });
    return res.json({ success: true, data: items });
  } catch (err) {
    return handleError(res, err);
  }
}

export function postCustomerDelivery(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "manageCustomerDeliveries");
  try {
    const result = createCustomerDelivery(req.db, req.store, actor, req.body);
    return res.status(result.idempotent_replay ? 200 : 201).json({
      success: true,
      ...(result.idempotent_replay ? { idempotent_replay: true } : {}),
      data: result.record
    });
  } catch (err) {
    return handleError(res, err);
  }
}

export function postVerifyCustomerDelivery(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "verifyCustomerDelivery");
  try {
    const updated = verifyCustomerDelivery(req.db, req.store, actor, req.params.id, req.body);
    return res.json({ success: true, data: updated });
  } catch (err) {
    return handleError(res, err);
  }
}

export function postCorrectCustomerDelivery(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "manageCustomerDeliveries");
  try {
    const result = correctCustomerDelivery(req.db, req.store, actor, req.params.id, req.body);
    return res.status(201).json({ success: true, data: result });
  } catch (err) {
    return handleError(res, err);
  }
}

export function postVoidCustomerDelivery(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "manageCustomerDeliveries");
  try {
    const updated = voidCustomerDelivery(req.db, req.store, actor, req.params.id, req.body);
    return res.json({ success: true, data: updated });
  } catch (err) {
    return handleError(res, err);
  }
}

export function postAttachCustomerDeliveryProof(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "verifyCustomerDelivery");
  try {
    const updated = attachCustomerDeliveryProof(req.db, req.store, actor, req.params.id, req.body);
    return res.status(201).json({ success: true, data: updated });
  } catch (err) {
    return handleError(res, err);
  }
}

export function getCustomerDeliveryAttachmentDownload(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "viewCustomerDeliveries");
  try {
    const file = getCustomerDeliveryAttachment(req.db, actor, req.params.id, req.params.attachmentId);
    const setHdr = typeof res.header === "function" ? res.header.bind(res) : (typeof res.setHeader === "function" ? res.setHeader.bind(res) : null);
    if (setHdr) {
      setHdr("X-Content-Type-Options", "nosniff");
      setHdr("Cache-Control", "no-store");
      setHdr("Content-Disposition", `inline; filename="${file.metadata.filename}"`);
    }
    return res.type(file.metadata.mime_type).send(file.buffer);
  } catch (err) {
    return handleError(res, err);
  }
}
