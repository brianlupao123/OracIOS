/**
 * reorderAlertController.js — HTTP handlers for Reorder Alerts
 *
 * Routes:
 *   POST   /inventory/reorder-alerts/scan         — scan inventory and generate alerts
 *   GET    /inventory/reorder-alerts               — list open alerts
 *   GET    /inventory/reorder-alerts/summary       — alert summary (counts by urgency)
 *   POST   /inventory/reorder-alerts/:id/acknowledge — acknowledge an alert
 *   POST   /inventory/reorder-alerts/:id/dismiss     — dismiss an alert
 */

import {
  scanAndGenerateAlerts,
  getOpenAlerts,
  acknowledgeAlert,
  dismissAlert,
  getAlertSummary,
} from "../services/reorderAlertService.js";
import { hasPermission } from "../permissions.js";

function getActor(req) {
  return req.db?.users?.find((u) => u.id === req.user?.id) || req.user || null;
}

export function postScanAlerts(req, res) {
  try {
    const actor = getActor(req);
    if (actor && !hasPermission(actor, "manageInventory") && !hasPermission(actor, "createProcurementRequest") && !hasPermission(actor, "approveProcurementRequest")) {
      return res.status(403).json({ ok: false, error: "Forbidden: insufficient permissions to scan reorder alerts." });
    }
    const db = req.db || req.app.locals.store?.db || req.app.locals.db;
    const store = req.store || req.app.locals.store;
    const alerts = scanAndGenerateAlerts({ db, store, actor });
    res.json({ ok: true, alerts, count: alerts.length });
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
}

export function getAlerts(req, res) {
  try {
    const actor = getActor(req);
    if (actor && !hasPermission(actor, "viewProcurement") && !hasPermission(actor, "manageInventory")) {
      return res.status(403).json({ ok: false, error: "Forbidden: insufficient permissions to view reorder alerts." });
    }
    const db = req.db || req.app.locals.store?.db || req.app.locals.db;
    const { urgency } = req.query;
    const alerts = getOpenAlerts({ db, urgency });
    res.json({ ok: true, alerts, count: alerts.length });
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
}

export function getSummary(req, res) {
  try {
    const actor = getActor(req);
    if (actor && !hasPermission(actor, "viewProcurement") && !hasPermission(actor, "manageInventory")) {
      return res.status(403).json({ ok: false, error: "Forbidden: insufficient permissions to view reorder alerts." });
    }
    const db = req.db || req.app.locals.store?.db || req.app.locals.db;
    const summary = getAlertSummary({ db });
    res.json({ ok: true, summary });
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
}

export function postAcknowledge(req, res) {
  try {
    const actor = getActor(req);
    if (actor && !hasPermission(actor, "manageInventory") && !hasPermission(actor, "approveProcurementRequest") && !hasPermission(actor, "createProcurementRequest")) {
      return res.status(403).json({ ok: false, error: "Forbidden: insufficient permissions to acknowledge reorder alerts." });
    }
    const db = req.db || req.app.locals.store?.db || req.app.locals.db;
    const alert = acknowledgeAlert({
      alertId: req.params.id,
      acknowledgedBy: actor?.id || req.body.acknowledgedBy,
      db,
    });
    res.json({ ok: true, alert });
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
}

export function postDismiss(req, res) {
  try {
    const actor = getActor(req);
    if (actor && !hasPermission(actor, "manageInventory") && !hasPermission(actor, "approveProcurementRequest")) {
      return res.status(403).json({ ok: false, error: "Forbidden: insufficient permissions to dismiss reorder alerts." });
    }
    const db = req.db || req.app.locals.store?.db || req.app.locals.db;
    const alert = dismissAlert({
      alertId: req.params.id,
      dismissedBy: actor?.id || req.body.dismissedBy,
      reason: req.body.reason,
      db,
    });
    res.json({ ok: true, alert });
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
}
