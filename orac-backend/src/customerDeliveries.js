import { createHash } from "node:crypto";
import { hasPermission, roles } from "./permissions.js";

const MICRO = 1_000_000;
const BLOCKED_OR_INACTIVE = new Set([
  "void", "voided", "superseded", "cancelled", "canceled", "rejected"
]);

function fail(status, code, message, details = {}) {
  return Object.assign(new Error(message), { status, code, details });
}

function clean(value, fallback = "") {
  return String(value ?? fallback).trim();
}

function toMicro(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  const micro = Math.round(num * MICRO);
  return Math.abs(num * MICRO - micro) < 1e-6 ? micro : null;
}

function fromMicro(micro) {
  return Number((Number(micro || 0) / MICRO).toFixed(6));
}

function fingerprint(command, payload) {
  return createHash("sha256").update(JSON.stringify({ command, payload })).digest("hex");
}

function userDisplay(db, userId) {
  const u = (db.users || []).find((item) => item.id === userId);
  return u ? { id: u.id, name: u.name || u.email || u.id, role: u.role } : null;
}

function resolveAuthority(db, payload) {
  const quotationId = clean(payload?.quotation_id);
  const dispatchId = clean(payload?.dispatch_card_id);
  let dispatch = dispatchId ? (db.dispatch_cards || []).find((d) => d.id === dispatchId) : null;
  if (dispatchId && !dispatch) throw fail(404, "DISPATCH_NOT_FOUND", `Dispatch card '${dispatchId}' not found.`);

  const quote = (db.quotes || []).find((q) => q.id === (quotationId || dispatch?.quotation_id)) || null;
  if (!quote) throw fail(404, "QUOTE_NOT_FOUND", "Approved quotation is required for outbound delivery.");
  if (dispatch && dispatch.quotation_id !== quote.id) {
    throw fail(409, "DELIVERY_DISPATCH_QUOTE_MISMATCH", "Dispatch card does not belong to the supplied quotation.");
  }

  const quoteStatusLower = String(quote.status || "").toLowerCase();
  if (["draft", "cancelled", "canceled"].includes(quoteStatusLower)) {
    throw fail(409, "DELIVERY_QUOTE_NOT_APPROVED", `Cannot record outbound delivery against quotation in '${quote.status}' status.`);
  }

  const poId = clean(payload?.purchase_order_id || dispatch?.purchase_order_id || quote.commercial_acceptance_po_id);
  const po = (db.purchase_orders || []).find((p) => p.id === poId || (!poId && p.quotation_id === quote.id && p.status === "verified")) || null;
  if (!po || po.status !== "verified") {
    throw fail(409, "DELIVERY_PO_NOT_VERIFIED", "A verified customer Purchase Order is required before recording outbound delivery.");
  }
  if (po.quotation_id && po.quotation_id !== quote.id) {
    throw fail(409, "DELIVERY_PO_QUOTE_MISMATCH", "Purchase Order does not match the target quotation.");
  }
  return { quote, po, dispatch };
}

function lineAllocatedMicro(db, quoteLineId, excludeDeliveryId = null) {
  let total = 0;
  for (const collection of [db.customer_deliveries || [], db.delivery_notes || []]) {
    for (const dn of collection) {
      if (dn.id === excludeDeliveryId) continue;
      if (BLOCKED_OR_INACTIVE.has(String(dn.status || "").toLowerCase())) continue;
      for (const dl of dn.lines || []) {
        if (dl.quote_line_id !== quoteLineId) continue;
        if (BLOCKED_OR_INACTIVE.has(String(dl.status || "").toLowerCase())) continue;
        const m = toMicro(dl.delivered_quantity ?? dl.accepted_quantity ?? dl.quantity);
        if (m) total += m;
      }
    }
  }
  return total;
}

function deliveryUsedOnIssuedInvoice(db, deliveryId) {
  const activeV5Invoices = new Set(
    (db.v5_invoices || [])
      .filter((inv) => String(inv.status || "").toLowerCase() !== "voided")
      .map((inv) => inv.id)
  );
  if ((db.v5_invoice_source_consumption || []).some(
    (c) => activeV5Invoices.has(c.invoice_id) && ["customer_delivery", "delivery_note"].includes(c.source_type) && c.source_id === deliveryId
  )) {
    return true;
  }
  const activeLegacyInvoices = new Set(
    (db.invoices || [])
      .filter((inv) => String(inv.status || "").toLowerCase() !== "voided")
      .map((inv) => inv.id)
  );
  return (db.invoice_lines || []).some(
    (line) => activeLegacyInvoices.has(line.invoice_id) && line.delivery_id === deliveryId
  );
}

function nextDeliveryNumber(db) {
  const year = new Intl.DateTimeFormat("en", { timeZone: "Africa/Harare", year: "numeric" }).format(new Date());
  const existing = [...(db.customer_deliveries || []), ...(db.delivery_notes || [])].length;
  return `DN-${year}-${String(existing + 1).padStart(5, "0")}`;
}

function validateDeliveryLines(db, quote, rawLines, excludeDeliveryId = null) {
  if (!Array.isArray(rawLines) || rawLines.length === 0) {
    throw fail(400, "DELIVERY_LINES_REQUIRED", "At least one approved order line with delivered_quantity is required.");
  }

  const quoteLines = (db.quote_lines || []).filter((l) => l.quotation_id === quote.id);
  const byId = new Map(quoteLines.map((l) => [l.id, l]));
  const seen = new Set();
  const normalizedLines = [];

  for (const item of rawLines) {
    const qLineId = clean(item?.quote_line_id);
    if (!qLineId) throw fail(400, "DELIVERY_LINE_ID_REQUIRED", "Each delivery line must reference quote_line_id.");
    if (seen.has(qLineId)) throw fail(409, "DELIVERY_DUPLICATE_LINE", `Order line '${qLineId}' appears more than once in this delivery.`);
    seen.add(qLineId);

    const ql = byId.get(qLineId);
    if (!ql) throw fail(404, "DELIVERY_LINE_NOT_FOUND", `Order line '${qLineId}' does not belong to quotation '${quote.id}'.`);

    const requestedMicro = toMicro(item?.delivered_quantity);
    if (requestedMicro === null) {
      throw fail(400, "DELIVERY_QUANTITY_INVALID", `delivered_quantity for '${ql.description || qLineId}' must be greater than zero.`);
    }

    const orderedMicro = toMicro(ql.quantity);
    if (orderedMicro === null) {
      throw fail(409, "DELIVERY_ORDERED_QUANTITY_INVALID", `Order line '${qLineId}' lacks a valid positive ordered quantity.`);
    }

    const priorMicro = lineAllocatedMicro(db, qLineId, excludeDeliveryId);
    if (priorMicro + requestedMicro > orderedMicro) {
      throw fail(
        409,
        "DELIVERY_QUANTITY_EXCEEDS_ORDERED",
        `Requested delivery (${fromMicro(requestedMicro)}) plus prior active deliveries (${fromMicro(priorMicro)}) exceeds ordered quantity (${fromMicro(orderedMicro)}) for '${ql.description || qLineId}'.`,
        {
          quote_line_id: qLineId,
          ordered_quantity: fromMicro(orderedMicro),
          already_delivered_quantity: fromMicro(priorMicro),
          requested_quantity: fromMicro(requestedMicro)
        }
      );
    }

    normalizedLines.push({
      quote_line_id: ql.id,
      po_line_number: ql.po_line_number || null,
      description: ql.description || ql.id,
      unit_of_measure: ql.unit_of_measure || "each",
      ordered_quantity: fromMicro(orderedMicro),
      delivered_quantity: fromMicro(requestedMicro),
      verified: false
    });
  }
  return normalizedLines;
}

export function publicCustomerDelivery(record, db, actor) {
  const { idempotency_key, idempotency_fingerprint, ...safe } = JSON.parse(JSON.stringify(record));
  const client = (db.clients || []).find((c) => c.id === record.client_id);
  const quote = (db.quotes || []).find((q) => q.id === record.quotation_id);
  const po = (db.purchase_orders || []).find((p) => p.id === record.purchase_order_id);
  const out = {
    ...safe,
    client_name: client?.name || null,
    quote_number: quote?.quote_number || quote?.id || null,
    po_reference: po?.po_reference || po?.id || null,
    created_by_user: userDisplay(db, record.created_by),
    verified_by_user: record.verified_by ? userDisplay(db, record.verified_by) : null,
    voided_by_user: record.voided_by ? userDisplay(db, record.voided_by) : null
  };
  if (actor?.role === roles.CLIENT_VIEWER) {
    delete out.internal_notes;
  }
  return out;
}

export function listCustomerDeliveries(db, actor, filters = {}) {
  if (!hasPermission(actor, "viewCustomerDeliveries")) {
    throw fail(403, "CUSTOMER_DELIVERIES_FORBIDDEN", `Role ${actor?.role || "Unknown"} cannot view customer deliveries.`);
  }
  const quoteFilter = clean(filters.quotation_id);
  const dispatchFilter = clean(filters.dispatch_card_id);
  const includeInactive = filters.include_inactive === true || filters.include_inactive === "true";

  return (db.customer_deliveries || [])
    .filter((item) => {
      if (actor.role === roles.CLIENT_VIEWER && item.client_id !== actor.client_id) return false;
      if (quoteFilter && item.quotation_id !== quoteFilter) return false;
      if (dispatchFilter && item.dispatch_card_id !== dispatchFilter) return false;
      if (!includeInactive && ["superseded"].includes(String(item.status || "").toLowerCase())) return false;
      return true;
    })
    .slice()
    .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))
    .map((item) => publicCustomerDelivery(item, db, actor));
}

export function createCustomerDelivery(db, store, actor, payload) {
  const idempotencyKey = payload?.idempotency_key ? clean(payload.idempotency_key) : null;
  const reqHash = fingerprint("create", payload);
  if (idempotencyKey) {
    const prior = (db.customer_deliveries || []).find((d) => d.idempotency_key === idempotencyKey);
    if (prior) {
      if (prior.idempotency_fingerprint && prior.idempotency_fingerprint !== reqHash) {
        throw fail(409, "IDEMPOTENCY_KEY_REUSED", "This idempotency_key was already used for a different delivery payload.");
      }
      return { idempotent_replay: true, record: publicCustomerDelivery(prior, db, actor) };
    }
  }

  const { quote, po, dispatch } = resolveAuthority(db, payload);
  const deliveryNumber = clean(payload?.delivery_number || payload?.delivery_reference || "") || nextDeliveryNumber(db);

  const dupRef = [...(db.customer_deliveries || []), ...(db.delivery_notes || [])].find(
    (d) => !BLOCKED_OR_INACTIVE.has(String(d.status || "").toLowerCase()) && clean(d.delivery_number) === deliveryNumber
  );
  if (dupRef) {
    throw fail(409, "DELIVERY_REFERENCE_DUPLICATE", `Active delivery reference '${deliveryNumber}' already exists.`);
  }

  const lines = validateDeliveryLines(db, quote, payload?.lines);
  const now = new Date().toISOString();

  const record = {
    id: store.id("cdel"),
    delivery_number: deliveryNumber,
    quotation_id: quote.id,
    purchase_order_id: po.id,
    dispatch_card_id: dispatch?.id || null,
    client_id: quote.client_id,
    status: "recorded_unverified",
    proof_of_delivery_verified: false,
    proof_of_delivery_ref: null,
    receiver_name: null,
    verified_by: null,
    verified_by_role: null,
    verified_at: null,
    verification_notes: "",
    dispatch_from: clean(payload?.dispatch_from || "Orac Systems Store / Operations"),
    deliver_to: clean(payload?.deliver_to || ""),
    delivery_date: clean(payload?.delivery_date || now.slice(0, 10)),
    notes: clean(payload?.notes),
    lines,
    corrected_from_delivery_id: null,
    superseded_by_delivery_id: null,
    void_reason: null,
    voided_by: null,
    voided_at: null,
    created_by: actor.id,
    created_by_role: actor.role,
    created_at: now,
    idempotency_key: idempotencyKey,
    idempotency_fingerprint: reqHash
  };

  (db.customer_deliveries ||= []).push(record);
  store.audit(db, actor, "customer_delivery", record.id, "CUSTOMER_DELIVERY_RECORDED", null, publicCustomerDelivery(record, db, actor));
  return { idempotent_replay: false, record: publicCustomerDelivery(record, db, actor) };
}

export function verifyCustomerDelivery(db, store, actor, deliveryId, payload) {
  const record = (db.customer_deliveries || []).find((d) => d.id === deliveryId);
  if (!record) throw fail(404, "CUSTOMER_DELIVERY_NOT_FOUND", "Customer delivery record not found.");
  if (actor.role === roles.CLIENT_VIEWER && record.client_id !== actor.client_id) {
    throw fail(403, "CUSTOMER_DELIVERY_CLIENT_FORBIDDEN", "Client Viewer may verify deliveries belonging only to their own client.");
  }
  if (record.status !== "recorded_unverified") {
    throw fail(409, "DELIVERY_NOT_VERIFIABLE", `Only an unverified delivery can verify POD (current status: '${record.status}').`);
  }
  if (actor.role !== roles.CLIENT_VIEWER && record.created_by === actor.id) {
    throw fail(403, "DELIVERY_TWO_PERSON_VERIFY_REQUIRED", "The Operations/Admin user who recorded an outbound delivery cannot self-verify Proof of Delivery.");
  }

  const podRef = clean(payload?.proof_of_delivery_ref || payload?.pod_ref);
  const receiverName = clean(payload?.receiver_name || (actor.role === roles.CLIENT_VIEWER ? actor.name : ""));
  if (!podRef || !receiverName) {
    throw fail(400, "DELIVERY_POD_PROOF_REQUIRED", "Both proof_of_delivery_ref and receiver_name are required to verify Proof of Delivery.");
  }

  const before = JSON.parse(JSON.stringify(record));
  const now = clean(payload?.verified_at) || new Date().toISOString();
  record.status = "verified";
  record.proof_of_delivery_verified = true;
  record.proof_of_delivery_ref = podRef;
  record.receiver_name = receiverName;
  record.verified_by = actor.id;
  record.verified_by_role = actor.role;
  record.verified_at = now;
  record.verification_notes = clean(payload?.notes);
  for (const dl of record.lines || []) {
    dl.verified = true;
    dl.proof_of_delivery_ref = podRef;
    dl.verified_at = now;
  }

  store.audit(db, actor, "customer_delivery", record.id, "CUSTOMER_DELIVERY_POD_VERIFIED", before, publicCustomerDelivery(record, db, actor));
  return publicCustomerDelivery(record, db, actor);
}

export function correctCustomerDelivery(db, store, actor, deliveryId, payload) {
  const original = (db.customer_deliveries || []).find((d) => d.id === deliveryId);
  if (!original) throw fail(404, "CUSTOMER_DELIVERY_NOT_FOUND", "Customer delivery record not found.");
  const origStatus = String(original.status || "").toLowerCase();
  if (["voided", "superseded"].includes(origStatus)) {
    throw fail(409, "DELIVERY_NOT_CORRECTABLE", `Delivery '${original.delivery_number}' is '${original.status}' and cannot be corrected.`);
  }
  if (deliveryUsedOnIssuedInvoice(db, original.id)) {
    throw fail(409, "DELIVERY_ALREADY_INVOICED", `Delivery '${original.delivery_number}' is linked to an issued invoice and cannot be rewritten.`);
  }

  const reason = clean(payload?.reason);
  if (!reason) throw fail(400, "DELIVERY_CORRECTION_REASON_REQUIRED", "A non-empty reason is required to correct an outbound delivery.");

  const quote = (db.quotes || []).find((q) => q.id === original.quotation_id);
  if (!quote) throw fail(404, "QUOTE_NOT_FOUND", "Linked quotation not found.");

  const lines = validateDeliveryLines(db, quote, payload?.lines, original.id);
  const beforeOriginal = JSON.parse(JSON.stringify(original));
  const now = new Date().toISOString();

  const existingRevs = (db.customer_deliveries || []).filter((d) => d.corrected_from_delivery_id === original.id).length;
  const replacement = {
    id: store.id("cdel"),
    delivery_number: clean(payload?.delivery_number || "") || `${original.delivery_number}-R${existingRevs + 1}`,
    quotation_id: original.quotation_id,
    purchase_order_id: original.purchase_order_id,
    dispatch_card_id: original.dispatch_card_id,
    client_id: original.client_id,
    status: "recorded_unverified",
    proof_of_delivery_verified: false,
    proof_of_delivery_ref: null,
    receiver_name: null,
    verified_by: null,
    verified_by_role: null,
    verified_at: null,
    verification_notes: "",
    dispatch_from: clean(payload?.dispatch_from || original.dispatch_from),
    deliver_to: clean(payload?.deliver_to || original.deliver_to),
    delivery_date: clean(payload?.delivery_date || original.delivery_date || now.slice(0, 10)),
    notes: clean(payload?.notes || reason),
    lines,
    corrected_from_delivery_id: original.id,
    superseded_by_delivery_id: null,
    void_reason: null,
    voided_by: null,
    voided_at: null,
    created_by: actor.id,
    created_by_role: actor.role,
    created_at: now,
    idempotency_key: payload?.idempotency_key ? clean(payload.idempotency_key) : null,
    idempotency_fingerprint: null
  };

  original.status = "superseded";
  original.proof_of_delivery_verified = false;
  original.superseded_by_delivery_id = replacement.id;
  original.superseded_at = now;
  original.correction_reason = reason;
  for (const dl of original.lines || []) {
    dl.verified = false;
    dl.status = "superseded";
  }

  db.customer_deliveries.push(replacement);
  store.audit(db, actor, "customer_delivery", original.id, "CUSTOMER_DELIVERY_SUPERSEDED", beforeOriginal, publicCustomerDelivery(original, db, actor));
  store.audit(db, actor, "customer_delivery", replacement.id, "CUSTOMER_DELIVERY_CORRECTED_REVISION", null, publicCustomerDelivery(replacement, db, actor));
  return { superseded_delivery_id: original.id, replacement: publicCustomerDelivery(replacement, db, actor) };
}

export function voidCustomerDelivery(db, store, actor, deliveryId, payload) {
  const record = (db.customer_deliveries || []).find((d) => d.id === deliveryId);
  if (!record) throw fail(404, "CUSTOMER_DELIVERY_NOT_FOUND", "Customer delivery record not found.");
  const st = String(record.status || "").toLowerCase();
  if (st === "voided") throw fail(409, "DELIVERY_ALREADY_VOIDED", `Delivery '${record.delivery_number}' is already voided.`);
  if (st === "superseded") throw fail(409, "DELIVERY_ALREADY_SUPERSEDED", `Delivery '${record.delivery_number}' is already superseded.`);
  if (deliveryUsedOnIssuedInvoice(db, record.id)) {
    throw fail(409, "DELIVERY_ALREADY_INVOICED", `Delivery '${record.delivery_number}' is linked to an issued invoice and cannot be voided.`);
  }

  const reason = clean(payload?.reason);
  if (!reason) throw fail(400, "DELIVERY_VOID_REASON_REQUIRED", "A non-empty reason is required to void an outbound delivery.");

  const before = JSON.parse(JSON.stringify(record));
  const now = new Date().toISOString();
  record.status = "voided";
  record.proof_of_delivery_verified = false;
  record.void_reason = reason;
  record.voided_by = actor.id;
  record.voided_at = now;
  for (const dl of record.lines || []) {
    dl.verified = false;
    dl.status = "voided";
  }

  store.audit(db, actor, "customer_delivery", record.id, "CUSTOMER_DELIVERY_VOIDED", before, publicCustomerDelivery(record, db, actor));
  return publicCustomerDelivery(record, db, actor);
}
