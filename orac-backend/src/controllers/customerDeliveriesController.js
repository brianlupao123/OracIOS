import { requirePermission } from "../permissions.js";
import { getActor } from "./coreController.js";
import {
  listCustomerDeliveries,
  createCustomerDelivery,
  verifyCustomerDelivery,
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
