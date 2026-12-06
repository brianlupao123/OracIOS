import { formatBusinessDate } from "./businessTimezone.js";

export const MICRO_UNITS = 1_000_000;

export const SERVICE_PRICING_BASES = new Set([
  "hourly",
  "minimum_hours",
  "fixed",
  "daily",
  "overtime",
  "call_out",
  "service",
  "labor",
  "labour"
]);

export const VERIFIED_DELIVERY_STATUSES = new Set([
  "verified",
  "accepted",
  "customer_accepted",
  "client_accepted",
  "confirmed",
  "delivered_verified",
  "pod_verified"
]);

export const BLOCKED_DELIVERY_STATUSES = new Set([
  "draft",
  "pending",
  "submitted",
  "in_transit",
  "dispatched",
  "unverified",
  "recorded_unverified",
  "rejected",
  "cancelled",
  "canceled",
  "void",
  "voided",
  "superseded"
]);

export function toMicroUnits(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  const micro = Math.round(num * MICRO_UNITS);
  return Math.abs(num * MICRO_UNITS - micro) < 1e-6 ? micro : null;
}

export function fromMicroUnits(micro) {
  return Number((Number(micro || 0) / MICRO_UNITS).toFixed(6));
}

export function toCentsValue(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Math.round(num * 100);
}

export function lineUnitPriceCents(line) {
  if (Number.isInteger(line?.unit_price_cents)) return line.unit_price_cents;
  return toCentsValue(line?.unit_price);
}

export function isSupplyQuoteLine(line) {
  const basis = String(line?.pricing_basis || "").trim().toLowerCase();
  const itemType = String(line?.item_type || "").trim().toLowerCase();
  if (basis === "material" || basis === "supply") return true;
  if (SERVICE_PRICING_BASES.has(basis)) return false;
  return itemType === "material" || itemType === "supply";
}

export function isServiceQuoteLine(line) {
  return !isSupplyQuoteLine(line);
}

export function isVerifiedCustomerDelivery(dn, dnLine = null) {
  const dnStatus = String(dn?.status || "").trim().toLowerCase();
  const lineStatus = String(dnLine?.status || "").trim().toLowerCase();
  if (BLOCKED_DELIVERY_STATUSES.has(dnStatus) || BLOCKED_DELIVERY_STATUSES.has(lineStatus)) {
    return false;
  }
  const verifiedFlag = Boolean(
    dnLine?.verified === true ||
    dnLine?.customer_accepted === true ||
    VERIFIED_DELIVERY_STATUSES.has(lineStatus) ||
    dn?.verified === true ||
    dn?.customer_accepted === true ||
    dn?.proof_of_delivery_verified === true ||
    VERIFIED_DELIVERY_STATUSES.has(dnStatus)
  );
  if (!verifiedFlag) return false;
  return Boolean(
    dn?.proof_of_delivery_ref ||
    dn?.pod_id ||
    dn?.verified_at ||
    dn?.customer_accepted_at ||
    dn?.accepted_at ||
    dn?.received_at ||
    dn?.verified_by ||
    dn?.receiver_name ||
    dn?.signed_by ||
    dn?.client_signer_name ||
    dnLine?.verified_at ||
    dnLine?.accepted_at ||
    dnLine?.proof_of_delivery_ref
  );
}

export function classifyOrderLines(db, quote, explicitLines = null) {
  const orderLines = Array.isArray(explicitLines)
    ? explicitLines
    : (quote ? (db.quote_lines || []).filter((l) => l.quotation_id === quote.id) : []);
  const supplyLines = orderLines.filter(isSupplyQuoteLine);
  const serviceLines = orderLines.filter((l) => !isSupplyQuoteLine(l));
  return {
    orderLines,
    supplyLines,
    serviceLines,
    requiresServiceApproval: serviceLines.length > 0 || supplyLines.length === 0,
    requiresSupplyDelivery: supplyLines.length > 0
  };
}

function dedupeRecords(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (!item?.id) {
      out.push(item);
      continue;
    }
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

function activeLegacyInvoicesForOrder(db, quote, po, job, excludeInvoiceId = null) {
  return (db.invoices || []).filter((inv) => {
    if (excludeInvoiceId && inv.id === excludeInvoiceId) return false;
    if (["void", "voided"].includes(String(inv.status || "").toLowerCase())) return false;
    if (quote && inv.quotation_id === quote.id) return true;
    if (po && inv.purchase_order_id === po.id) return true;
    if (job && inv.dispatch_card_id === job.id) return true;
    return false;
  });
}

function activeV5InvoicesMap(db, excludeInvoiceId = null) {
  const map = new Map();
  for (const inv of db.v5_invoices || []) {
    if (excludeInvoiceId && inv.id === excludeInvoiceId) continue;
    if (["void", "voided"].includes(String(inv.status || "").toLowerCase())) continue;
    map.set(inv.id, inv);
  }
  return map;
}

export function collectVerifiedSupplyEvidence(db, quote, po = null, job = null, { excludeInvoiceId = null } = {}) {
  const classified = classifyOrderLines(db, quote);
  const quoteId = quote?.id || null;
  const poId = po?.id || job?.purchase_order_id || quote?.commercial_acceptance_po_id || null;
  const dispatchId = job?.id || null;

  const allDeliveries = dedupeRecords([
    ...(db.customer_deliveries || []),
    ...(db.delivery_notes || [])
  ]).filter((dn) =>
    (quoteId && dn.quotation_id === quoteId) ||
    (poId && dn.purchase_order_id === poId) ||
    (dispatchId && dn.dispatch_card_id === dispatchId)
  );

  let unverifiedCount = 0;
  let voidedOrSupersededCount = 0;
  for (const dn of allDeliveries) {
    const st = String(dn.status || "").trim().toLowerCase();
    if (["void", "voided", "superseded", "cancelled", "canceled", "rejected"].includes(st)) {
      voidedOrSupersededCount += 1;
    } else if (!isVerifiedCustomerDelivery(dn, null)) {
      unverifiedCount += 1;
    }
  }

  const verifiedDeliveries = allDeliveries
    .filter((dn) => isVerifiedCustomerDelivery(dn, null))
    .sort((a, b) => String(a.verified_at || a.created_at || "").localeCompare(String(b.verified_at || b.created_at || "")));

  const legacyInvoices = activeLegacyInvoicesForOrder(db, quote, po, job, excludeInvoiceId);
  const legacyInvIds = new Set(legacyInvoices.map((inv) => inv.id));
  const v5Active = activeV5InvoicesMap(db, excludeInvoiceId);

  // Track already-billed qty per quote_line_id and per delivery_id::quote_line_id
  const billedByQuoteLine = new Map();
  const billedByDeliveryLine = new Map();

  for (const il of db.invoice_lines || []) {
    if (!legacyInvIds.has(il.invoice_id)) continue;
    const qtyMicro = toMicroUnits(il.quantity);
    if (!qtyMicro) continue;
    if (il.quote_line_id) {
      billedByQuoteLine.set(il.quote_line_id, (billedByQuoteLine.get(il.quote_line_id) || 0) + qtyMicro);
    }
    if (il.delivery_id && il.quote_line_id) {
      const k = `${il.delivery_id}::${il.quote_line_id}`;
      billedByDeliveryLine.set(k, (billedByDeliveryLine.get(k) || 0) + qtyMicro);
    }
  }

  for (const v5il of db.v5_invoice_lines || []) {
    if (!v5Active.has(v5il.invoice_id)) continue;
    const qtyMicro = Number(v5il.quantity_micro_units || 0) || toMicroUnits(v5il.quantity) || 0;
    if (!qtyMicro || !v5il.quote_line_id) continue;
    billedByQuoteLine.set(v5il.quote_line_id, (billedByQuoteLine.get(v5il.quote_line_id) || 0) + qtyMicro);
  }

  for (const cons of db.v5_invoice_source_consumption || []) {
    if (!v5Active.has(cons.invoice_id)) continue;
    if (!["customer_delivery", "delivery_note"].includes(cons.source_type)) continue;
    const qtyMicro = Number(cons.quantity_micro_units || 0);
    if (!qtyMicro || !cons.source_id || !cons.quote_line_id) continue;
    const k = `${cons.source_id}::${cons.quote_line_id}`;
    billedByDeliveryLine.set(k, (billedByDeliveryLine.get(k) || 0) + qtyMicro);
  }

  const lineSummaries = [];
  const billableSupplyItems = [];
  let verifiedTotalMicro = 0;
  let billableTotalMicro = 0;
  let billableSupplyCents = 0;

  for (const ql of classified.supplyLines) {
    const orderedMicro = toMicroUnits(ql.quantity);
    const unitPriceCents = lineUnitPriceCents(ql) ?? 0;
    const billedLineMicro = billedByQuoteLine.get(ql.id) || 0;
    let lineVerifiedMicro = 0;
    const portions = [];

    for (const dn of verifiedDeliveries) {
      for (const dl of dn.lines || []) {
        if (dl.quote_line_id !== ql.id) continue;
        if (!isVerifiedCustomerDelivery(dn, dl)) continue;
        const dlMicro = toMicroUnits(dl.delivered_quantity ?? dl.accepted_quantity ?? dl.quantity);
        if (!dlMicro) continue;
        lineVerifiedMicro += dlMicro;
        const delConsumedMicro = billedByDeliveryLine.get(`${dn.id}::${ql.id}`) || 0;
        const delFreeMicro = Math.max(0, dlMicro - delConsumedMicro);
        portions.push({
          delivery_id: dn.id,
          delivery_number: dn.delivery_number || dn.id,
          proof_of_delivery_ref: dl.proof_of_delivery_ref || dn.proof_of_delivery_ref || dn.pod_id || null,
          verified_by: dn.verified_by || null,
          verified_at: dl.verified_at || dn.verified_at || null,
          delivered_micro: dlMicro,
          available_micro: delFreeMicro
        });
      }
    }

    verifiedTotalMicro += lineVerifiedMicro;
    const cappedVerifiedMicro = orderedMicro !== null ? Math.min(lineVerifiedMicro, orderedMicro) : lineVerifiedMicro;
    let remainingToBillMicro = Math.max(0, cappedVerifiedMicro - billedLineMicro);
    billableTotalMicro += remainingToBillMicro;

    // Attribute remaining billable quantity FIFO across unconsumed verified deliveries
    let unallocatedMicro = remainingToBillMicro;
    const hasDeliveryLinkedBilled = portions.some((p) => (billedByDeliveryLine.get(`${p.delivery_id}::${ql.id}`) || 0) > 0);
    for (const portion of portions) {
      if (unallocatedMicro <= 0) break;
      const portionCap = hasDeliveryLinkedBilled ? portion.available_micro : portion.delivered_micro;
      const takeMicro = Math.min(unallocatedMicro, portionCap);
      if (takeMicro <= 0) continue;
      unallocatedMicro -= takeMicro;
      const lineTotalCents = Math.round((takeMicro * unitPriceCents) / MICRO_UNITS);
      billableSupplyCents += lineTotalCents;
      billableSupplyItems.push({
        quote_line_id: ql.id,
        po_line_number: ql.po_line_number || null,
        delivery_id: portion.delivery_id,
        delivery_number: portion.delivery_number,
        proof_of_delivery_ref: portion.proof_of_delivery_ref,
        verified_at: portion.verified_at,
        description: ql.description || ql.id,
        unit_of_measure: ql.unit_of_measure || "each",
        quantity_micro: takeMicro,
        quantity: fromMicroUnits(takeMicro),
        unit_price_cents: unitPriceCents,
        unit_price: Number((unitPriceCents / 100).toFixed(2)),
        line_total_cents: lineTotalCents,
        line_total: Number((lineTotalCents / 100).toFixed(2))
      });
    }

    // Fallback if previous invoice billed without delivery_id link but verified headroom remains
    if (unallocatedMicro > 0 && portions.length > 0) {
      const firstPortion = portions[portions.length - 1];
      const lineTotalCents = Math.round((unallocatedMicro * unitPriceCents) / MICRO_UNITS);
      billableSupplyCents += lineTotalCents;
      billableSupplyItems.push({
        quote_line_id: ql.id,
        po_line_number: ql.po_line_number || null,
        delivery_id: firstPortion.delivery_id,
        delivery_number: firstPortion.delivery_number,
        proof_of_delivery_ref: firstPortion.proof_of_delivery_ref,
        verified_at: firstPortion.verified_at,
        description: ql.description || ql.id,
        unit_of_measure: ql.unit_of_measure || "each",
        quantity_micro: unallocatedMicro,
        quantity: fromMicroUnits(unallocatedMicro),
        unit_price_cents: unitPriceCents,
        unit_price: Number((unitPriceCents / 100).toFixed(2)),
        line_total_cents: lineTotalCents,
        line_total: Number((lineTotalCents / 100).toFixed(2))
      });
    }

    lineSummaries.push({
      quote_line_id: ql.id,
      ordered_micro: orderedMicro,
      verified_micro: lineVerifiedMicro,
      billed_micro: billedLineMicro,
      remaining_billable_micro: remainingToBillMicro,
      portions
    });
  }

  return {
    ...classified,
    deliveries: verifiedDeliveries,
    allDeliveries,
    lineSummaries,
    verifiedTotalMicro,
    billableTotalMicro,
    billableSupplyCents,
    billableSupplyItems,
    unverifiedCount,
    voidedOrSupersededCount
  };
}

export function orderHasRemainingUnbilledBalance(db, quote, po = null, job = null) {
  if (!quote) return false;
  const orderLines = (db.quote_lines || []).filter((l) => l.quotation_id === quote.id);
  const supplyLines = orderLines.filter(isSupplyQuoteLine);
  if (supplyLines.length === 0) return false;

  const legacyInvoices = activeLegacyInvoicesForOrder(db, quote, po, job);
  const legacyInvIds = new Set(legacyInvoices.map((inv) => inv.id));
  const v5Active = activeV5InvoicesMap(db);

  for (const ql of supplyLines) {
    const orderedMicro = toMicroUnits(ql.quantity);
    if (orderedMicro === null) continue;
    let billedMicro = 0;
    for (const il of db.invoice_lines || []) {
      if (!legacyInvIds.has(il.invoice_id) || il.quote_line_id !== ql.id) continue;
      billedMicro += toMicroUnits(il.quantity) || 0;
    }
    for (const v5il of db.v5_invoice_lines || []) {
      if (!v5Active.has(v5il.invoice_id) || v5il.quote_line_id !== ql.id) continue;
      billedMicro += Number(v5il.quantity_micro_units || 0) || toMicroUnits(v5il.quantity) || 0;
    }
    if (billedMicro < orderedMicro) return true;
  }

  return false;
}

export function evaluateInvoiceDocumentEvidence(db, doc) {
  const quoteLinesById = new Map((db.quote_lines || []).map((l) => [l.id, l]));
  const invLines = doc.lines || [];

  const referencedQuoteLines = [];
  const seenQlIds = new Set();
  for (const il of invLines) {
    if (il.quote_line_id && quoteLinesById.has(il.quote_line_id) && !seenQlIds.has(il.quote_line_id)) {
      seenQlIds.add(il.quote_line_id);
      referencedQuoteLines.push(quoteLinesById.get(il.quote_line_id));
    }
  }

  const effectiveQuoteLines = referencedQuoteLines.length > 0
    ? referencedQuoteLines
    : (doc.quote ? (db.quote_lines || []).filter((l) => l.quotation_id === doc.quote.id) : []);

  const classified = classifyOrderLines(db, doc.quote, effectiveQuoteLines);

  // 1. Service evidence rule (also preserves legacy untyped fixture rule)
  if (classified.requiresServiceApproval && (doc.worksheets || []).length === 0) {
    return {
      status: 409,
      code: "APPROVED_WORKSHEET_REQUIRED",
      message: "Invoice document blocked: supervisor-approved timesheet is required."
    };
  }

  // 2. Supply evidence rule: must have verified delivery POD and no overbilling vs verified delivery
  if (classified.requiresSupplyDelivery) {
    const quoteId = doc.quote?.id || doc.invoice?.quotation_id || null;
    const poId = doc.po?.id || doc.invoice?.purchase_order_id || null;
    const dispatchId = doc.job?.id || doc.invoice?.dispatch_card_id || null;

    const allDeliveries = dedupeRecords([
      ...(db.customer_deliveries || []),
      ...(db.delivery_notes || [])
    ]);
    const orderDeliveries = allDeliveries.filter((dn) =>
      (quoteId && dn.quotation_id === quoteId) ||
      (poId && dn.purchase_order_id === poId) ||
      (dispatchId && dn.dispatch_card_id === dispatchId)
    );
    const verifiedOrderDeliveries = orderDeliveries.filter((dn) => isVerifiedCustomerDelivery(dn, null));

    if (verifiedOrderDeliveries.length === 0) {
      return {
        status: 409,
        code: "DELIVERY_EVIDENCE_MISSING",
        message: "Invoice document blocked: verified customer delivery (POD) is required for supply items."
      };
    }

    // If any invoice line explicitly cites a delivery_id, verify that exact delivery is verified and active
    for (const il of invLines) {
      if (!il.delivery_id) continue;
      const refDn = allDeliveries.find((d) => d.id === il.delivery_id) || null;
      if (!refDn || !isVerifiedCustomerDelivery(refDn, null)) {
        return {
          status: 409,
          code: "DELIVERY_EVIDENCE_INVALID",
          message: `Invoice document blocked: referenced delivery '${il.delivery_id}' is unverified, voided, or superseded.`
        };
      }
    }

    // Verify per supply quote_line_id that active invoiced qty <= verified delivered qty
    const invStatusLower = String(doc.invoice?.status || "").toLowerCase();
    const isVoidedInvoice = ["void", "voided"].includes(invStatusLower);
    if (!isVoidedInvoice) {
      const legacyInvoices = activeLegacyInvoicesForOrder(db, doc.quote, doc.po, doc.job, null);
      const legacyIds = new Set(legacyInvoices.map((i) => i.id));
      const v5Active = activeV5InvoicesMap(db);

      for (const ql of classified.supplyLines) {
        let verifiedMicro = 0;
        for (const dn of verifiedOrderDeliveries) {
          for (const dl of dn.lines || []) {
            if (dl.quote_line_id !== ql.id) continue;
            if (!isVerifiedCustomerDelivery(dn, dl)) continue;
            verifiedMicro += toMicroUnits(dl.delivered_quantity ?? dl.accepted_quantity ?? dl.quantity) || 0;
          }
        }
        if (verifiedMicro <= 0) {
          return {
            status: 409,
            code: "DELIVERY_EVIDENCE_MISSING",
            message: `Invoice document blocked: verified customer delivery (POD) is required for supply line '${ql.description || ql.id}'.`
          };
        }

        let billedMicro = 0;
        for (const il of db.invoice_lines || []) {
          if (!legacyIds.has(il.invoice_id) || il.quote_line_id !== ql.id) continue;
          billedMicro += toMicroUnits(il.quantity) || 0;
        }
        for (const v5il of db.v5_invoice_lines || []) {
          if (!v5Active.has(v5il.invoice_id) || v5il.quote_line_id !== ql.id) continue;
          billedMicro += Number(v5il.quantity_micro_units || 0) || toMicroUnits(v5il.quantity) || 0;
        }
        if (billedMicro > verifiedMicro) {
          return {
            status: 409,
            code: "INVOICE_EXCEEDS_VERIFIED_DELIVERY",
            message: `Invoice document blocked: invoiced quantity (${fromMicroUnits(billedMicro)}) exceeds verified customer delivery (${fromMicroUnits(verifiedMicro)}) for '${ql.description || ql.id}'.`
          };
        }
      }
    }
  }

  return null;
}

export function formatDeliveryRefsSummary(deliveries = [], invoiceLines = []) {
  const dnRefs = [];
  const podRefs = [];
  const podAttRefs = [];
  const seenDn = new Set();
  const seenPod = new Set();
  const seenAtt = new Set();

  for (const dn of deliveries || []) {
    const num = dn.delivery_number || dn.id;
    if (num && !seenDn.has(num)) {
      seenDn.add(num);
      dnRefs.push(num);
    }
    const pod = dn.proof_of_delivery_ref || dn.pod_id;
    if (pod && !seenPod.has(pod)) {
      seenPod.add(pod);
      podRefs.push(pod);
    }
    if (dn.proof_attachment?.filename) {
      const label = dn.proof_attachment.sha256
        ? `${dn.proof_attachment.filename} (${String(dn.proof_attachment.sha256).slice(0, 12)})`
        : dn.proof_attachment.filename;
      if (!seenAtt.has(label)) {
        seenAtt.add(label);
        podAttRefs.push(label);
      }
    }
  }
  for (const il of invoiceLines || []) {
    const num = il.delivery_number || il.delivery_id;
    if (num && !seenDn.has(num)) {
      seenDn.add(num);
      dnRefs.push(num);
    }
    if (il.proof_of_delivery_ref && !seenPod.has(il.proof_of_delivery_ref)) {
      seenPod.add(il.proof_of_delivery_ref);
      podRefs.push(il.proof_of_delivery_ref);
    }
  }
  return {
    deliveryNumbersText: dnRefs.length ? dnRefs.join(", ") : null,
    podRefsText: podRefs.length ? podRefs.join(", ") : null,
    podAttachmentsText: podAttRefs.length ? podAttRefs.join(", ") : null,
    verifiedDateText: deliveries?.[0]?.verified_at ? (formatBusinessDate(deliveries[0].verified_at) || null) : null
  };
}
