import { requirePermission } from "../permissions.js";

const INTERRUPTED_AFTER_MS = 2 * 60_000;
const outcomes = ["receipt_confirmed", "provider_not_accepted"];
const providerReference = /^[A-Za-z0-9._:/-]{3,120}$/;

export function effectivePayslipDeliveryStatus(attempt) {
  return attempt.reconciliation?.outcome || attempt.status;
}

function financeActor(req, res) {
  res.set("Cache-Control", "no-store");
  const actor = req.db.users.find((user) => user.id === req.user?.id);
  requirePermission(actor, "reconcilePayslipDelivery");
  return actor;
}

function actions(attempt, now) {
  if (attempt.reconciliation) return [];
  if (attempt.status === "provider_accepted") return ["receipt_confirmed"];
  if (attempt.status === "held") return outcomes;
  if (attempt.status === "reserved" && Date.parse(attempt.requested_at) <= now - INTERRUPTED_AFTER_MS) return outcomes;
  return [];
}

function summary(attempt, now) {
  return {
    id: attempt.id,
    message_id: attempt.message_id || null,
    payroll_reference: attempt.payroll_reference || null,
    retry_of: attempt.retry_of || null,
    status: effectivePayslipDeliveryStatus(attempt),
    requested_at: attempt.requested_at,
    reconciliation: attempt.reconciliation || null,
    allowed_outcomes: actions(attempt, now)
  };
}

export function listPayslipDeliveries(req, res) {
  financeActor(req, res);
  const now = Date.now();
  const attempts = req.db.payslip_email_deliveries || [];
  return res.json({ success: true, data: attempts.slice(-50).reverse().map((item) => summary(item, now)) });
}

export function reconcilePayslipDelivery(req, res) {
  const actor = financeActor(req, res);
  const attempt = (req.db.payslip_email_deliveries || []).find((item) => item.id === req.params.id);
  if (!attempt) return res.status(404).json({ success: false, message: "Payslip delivery attempt not found." });
  const outcome = req.body?.outcome;
  const reference = typeof req.body?.provider_reference === "string" ? req.body.provider_reference.trim() : "";
  if (!outcomes.includes(outcome) || !providerReference.test(reference)) {
    return res.status(422).json({ success: false, message: "Choose an outcome and provide a valid provider or inbox evidence reference." });
  }
  const now = Date.now();
  if (attempt.reconciliation?.outcome === outcome && attempt.reconciliation.provider_reference === reference) {
    return res.json({ success: true, data: summary(attempt, now) });
  }
  if (!actions(attempt, now).includes(outcome)) {
    return res.status(409).json({ success: false, message: "This delivery cannot be reconciled with that outcome." });
  }
  attempt.reconciliation = {
    outcome, provider_reference: reference, recorded_by: actor.id, recorded_at: new Date(now).toISOString()
  };
  req.store.audit(req.db, actor, "payslip_email_delivery", attempt.id, "PAYSLIP_EMAIL_RECONCILED", null, {
    outcome, provider_reference: reference, previous_status: attempt.status
  });
  return res.json({ success: true, data: summary(attempt, now) });
}
