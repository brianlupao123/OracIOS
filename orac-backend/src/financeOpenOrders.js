import { isEligibleForDb } from "./timesheetEligibility.js";
import { countedTimesheets } from "./timesheetReview.js";
import { invoiceReadinessBlock } from "./invoiceReadiness.js";
import { settlementSummary } from "./invoiceSettlement.js";
import { resolveApprovedRegisterCoverage } from "./v5InvoiceWriter.js";
import { formatBusinessDate } from "./businessTimezone.js";
import { BusinessRuleError } from "./shared/errors/BusinessRuleError.js";

const MICRO_UNITS = 1000000;
const OVERLAP_EXCEPTION_CODES = new Set([
  "OVERLAPPING_JOBS",
  "BILLABLE_ENTRY_OVERLAP",
  "ROW_CLAIMED_ELSEWHERE",
  "DUPLICATE_RECORDS"
]);

const isVoided = (record) => ["void", "voided", "cancelled", "canceled"].includes(String(record?.status || "").trim().toLowerCase());
const isCancelled = (record) => ["cancelled", "canceled"].includes(String(record?.status || "").trim().toLowerCase());
const isDraftInvoice = (record) => ["draft", "prepared"].includes(String(record?.status || "").trim().toLowerCase());
const isDraftQuote = (quote) => String(quote?.status || "").trim().toLowerCase() === "draft";

function toCents(value) {
  if (value === null || value === undefined || value === "") return null;
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Math.round(num * 100);
}

function fromCents(cents) {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return null;
  return Number((cents / 100).toFixed(2));
}

function toMicro(value) {
  if (value === null || value === undefined || value === "") return null;
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Math.round(num * MICRO_UNITS);
}

function fromMicro(micro) {
  if (micro === null || micro === undefined || !Number.isFinite(micro)) return null;
  return Number((micro / MICRO_UNITS).toFixed(6));
}

function dedupeById(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (!item?.id || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

function lineApprovedCents(line) {
  if (Number.isInteger(line?.line_total_cents)) return line.line_total_cents;
  const lineTotal = toCents(line?.line_total);
  if (lineTotal !== null) return lineTotal;
  const qty = Number(line?.quantity);
  if (!Number.isFinite(qty)) return null;
  if (Number.isInteger(line?.unit_price_cents)) {
    return Math.round(qty * line.unit_price_cents);
  }
  const unitPrice = toCents(line?.unit_price);
  if (unitPrice !== null) {
    return Math.round((qty * unitPrice * 100) / 100);
  }
  return null;
}

function lineUnitPriceCents(line) {
  if (Number.isInteger(line?.unit_price_cents)) return line.unit_price_cents;
  return toCents(line?.unit_price);
}

const SERVICE_BASES = new Set([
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

function isSupplyLine(line) {
  const basis = String(line?.pricing_basis || "").trim().toLowerCase();
  const costType = String(line?.cost_type || "").trim().toLowerCase();
  const itemType = String(line?.item_type || "").trim().toLowerCase();
  if (basis === "material" || basis === "supply") return true;
  if (SERVICE_BASES.has(basis)) return false;
  return itemType === "material" || itemType === "supply" || costType === "material" || costType === "supply";
}

function resolveQuoteNetCents(quote, quoteLines) {
  if (Number.isInteger(quote?.net_subtotal_cents)) return quote.net_subtotal_cents;
  if (Number.isInteger(quote?.pre_tax_total_cents)) {
    const discountCents = Number.isInteger(quote?.discount_cents) ? quote.discount_cents : 0;
    return Math.max(0, quote.pre_tax_total_cents - discountCents);
  }
  if (quoteLines.length > 0) {
    let sum = 0;
    let allKnown = true;
    for (const l of quoteLines) {
      const c = lineApprovedCents(l);
      if (c === null) {
        allKnown = false;
        break;
      }
      sum += c;
    }
    if (allKnown) return sum;
  }
  return toCents(quote?.total_amount);
}

function resolveOrderType(quoteLines) {
  if (!quoteLines.length) return "unclassified";
  let hasSupply = false;
  let hasService = false;
  for (const line of quoteLines) {
    if (isSupplyLine(line)) hasSupply = true;
    else hasService = true;
  }
  if (hasSupply && hasService) return "mixed";
  if (hasSupply) return "supply";
  if (hasService) return "service";
  return "unclassified";
}

function resolveDepartment(quote, dispatches, matchingRegisters, orderType) {
  const explicitQuoteDept = String(quote?.department || quote?.department_section || "").trim();
  if (explicitQuoteDept) return { department: explicitQuoteDept, department_source: "quote" };

  const dispatchDept = dispatches.map((d) => String(d?.department_section || "").trim()).find(Boolean);
  if (dispatchDept) return { department: dispatchDept, department_source: "dispatch" };

  const regDept = matchingRegisters.map((r) => String(r?.scope?.department_section || r?.department_section || "").trim()).find(Boolean);
  if (regDept) return { department: regDept, department_source: "worksheet_register" };

  if (orderType === "supply") return { department: "Supply", department_source: "derived_lines" };
  if (orderType === "service") return { department: "Service", department_source: "derived_lines" };
  if (orderType === "mixed") return { department: "Service and Supply", department_source: "derived_lines" };
  return { department: "Unspecified", department_source: "unspecified" };
}

function formatIsoDay(value) {
  if (!value) return null;
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const formatted = formatBusinessDate(text);
  return formatted || null;
}

function v5InvoiceSettlement(db, inv, fallbackTotalCents) {
  const activePayments = (db.invoice_payments || []).filter((p) => p.invoice_id === inv.id && !p.voided_at);
  const issuedCredits = (db.invoice_credit_notes || []).filter((n) => n.invoice_id === inv.id && n.status === "issued");
  const paidCents = activePayments.reduce((s, p) => s + (toCents(p.amount) || 0), 0);
  const creditedCents = issuedCredits.reduce((s, n) => s + (toCents(n.amount) || 0), 0);
  const totalCents = Number.isInteger(inv.grand_total_cents) ? inv.grand_total_cents : fallbackTotalCents;
  if (totalCents === null) return null;
  const effectiveCents = Math.max(0, totalCents - creditedCents);
  const outstandingCents = Math.max(0, effectiveCents - paidCents);
  return {
    paid_cents: paidCents,
    credited_cents: creditedCents,
    outstanding_cents: outstandingCents,
    payment_count: activePayments.length,
    credit_note_count: issuedCredits.length
  };
}

function invoiceSettlementStatus(inv, summary) {
  if (!summary) return "unknown";
  if (summary.credited_cents > 0 && summary.paid_cents === 0 && summary.outstanding_cents === 0) {
    return "credited";
  }
  if (summary.outstanding_cents === 0 && summary.paid_cents > 0) return "paid";
  if (summary.paid_cents > 0) return "partially_paid";
  if (summary.credited_cents > 0) return "credited_partial";
  const status = String(inv?.status || "").toLowerCase();
  if (status === "paid" || status === "settled") return "paid";
  if (status === "partially_paid") return "partially_paid";
  return "unpaid";
}

function registerCoverageForOrder(db, orderQuotes, orderPoIds, orderDispatches, approvedWorksheets) {
  const matchedRegisters = [];
  const seenRegIds = new Set();
  const addReg = (reg) => {
    if (!reg?.id || seenRegIds.has(reg.id)) return;
    seenRegIds.add(reg.id);
    matchedRegisters.push(reg);
  };

  const quoteIds = new Set(orderQuotes.map((q) => q.id));
  const worksheetIds = new Set(approvedWorksheets.map((w) => w.id));
  const dispatchWorkerDates = new Set();
  for (const w of approvedWorksheets) {
    if (w.technician_id && w.work_date) dispatchWorkerDates.add(`${w.technician_id}::${w.work_date}`);
  }

  for (const reg of db.worksheet_registers || []) {
    const regQuoteId = reg.scope?.quote_id || reg.quote_id;
    const regPoId = reg.scope?.purchase_order_id || reg.purchase_order_id;
    if ((regQuoteId && quoteIds.has(regQuoteId)) || (regPoId && orderPoIds.has(regPoId))) {
      addReg(reg);
      continue;
    }
    const rosterMap = new Map((reg.roster || []).map((r) => [r.key, r.technician_id]));
    const touchesWorksheet = (reg.lines || []).some((line) => {
      if (line.worksheet_id && worksheetIds.has(line.worksheet_id)) return true;
      if ((line.sources || []).some((s) => worksheetIds.has(s.record_id) || worksheetIds.has(s.worksheet_id))) return true;
      const techId = rosterMap.get(line.roster_key);
      return techId && line.date && dispatchWorkerDates.has(`${techId}::${line.date}`);
    });
    if (touchesWorksheet) addReg(reg);
  }

  // Resolve coverage once per unique approved worksheet using existing v5 logic
  const primaryQuote = orderQuotes[0] || null;
  const coverageByWorksheetId = new Map();
  const uncoveredWorksheetIds = [];
  for (const ws of approvedWorksheets) {
    const cov = resolveApprovedRegisterCoverage(db, ws, primaryQuote);
    if (cov) {
      coverageByWorksheetId.set(ws.id, cov);
      const regObj = (db.worksheet_registers || []).find((r) => r.id === cov.register_id);
      if (regObj) addReg(regObj);
    } else {
      uncoveredWorksheetIds.push(ws.id);
    }
  }

  const unresolvedOverlaps = [];
  for (const reg of matchedRegisters) {
    if (String(reg.status || "").toLowerCase() === "cancelled") continue;
    for (const ex of reg.exceptions || []) {
      if (!ex.acknowledged_at && OVERLAP_EXCEPTION_CODES.has(ex.code)) {
        unresolvedOverlaps.push({
          register_id: reg.id,
          register_reference: reg.reference || reg.id,
          code: ex.code,
          severity: ex.severity || "high",
          key: ex.key || null,
          message: ex.message || `Unresolved ${ex.code} overlap in worksheet register ${reg.reference || reg.id}.`
        });
      }
    }
  }

  return {
    matchedRegisters,
    coverageByWorksheetId,
    uncoveredWorksheetIds,
    unresolvedOverlaps
  };
}

const VERIFIED_DELIVERY_STATUSES = new Set([
  "verified",
  "accepted",
  "customer_accepted",
  "client_accepted",
  "confirmed",
  "delivered_verified",
  "pod_verified"
]);
const BLOCKED_DELIVERY_STATUSES = new Set([
  "draft",
  "pending",
  "submitted",
  "in_transit",
  "dispatched",
  "unverified",
  "rejected",
  "cancelled",
  "canceled",
  "void",
  "voided",
  "superseded"
]);

function isVerifiedCustomerDelivery(dn, dnLine) {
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

function collectMaterialDeliveryEvidence(db, orderDispatches, orderPoIds = new Set(), orderQuoteIds = new Set()) {
  const dispatchIds = new Set(orderDispatches.map((d) => d.id));
  const usages = dedupeById(
    (db.material_usage || []).filter((m) =>
      dispatchIds.has(m.dispatch_card_id) && !isVoided(m) && !isCancelled(m)
    )
  );
  const sivs = dedupeById(
    (db.store_issue_vouchers || []).filter((s) =>
      dispatchIds.has(s.dispatch_card_id) && !isVoided(s) && !isCancelled(s)
    )
  );
  const stockById = new Map((db.stock_items || []).map((s) => [s.id, s]));
  const deliveries = [
    ...(db.delivery_notes || []),
    ...(db.customer_deliveries || [])
  ].filter((dn) =>
    (dispatchIds.has(dn.dispatch_card_id) || orderPoIds.has(dn.purchase_order_id) || orderQuoteIds.has(dn.quotation_id)) &&
    !["cancelled", "canceled", "void", "voided", "rejected", "superseded"].includes(String(dn.status || "").toLowerCase())
  );

  // Map V5 allocations (material_usage_id -> quote_line_id)
  const v5AllocByUsage = new Map();
  for (const alloc of db.v5_material_allocations || []) {
    if (alloc.material_usage_id) v5AllocByUsage.set(alloc.material_usage_id, alloc);
  }

  return { usages, sivs, stockById, deliveries, v5AllocByUsage };
}

function matchUsageToSupplyLine(usage, line, v5AllocByUsage) {
  const alloc = v5AllocByUsage.get(usage.id);
  if (alloc?.quote_line_id) {
    return alloc.quote_line_id === line.id ? "v5_material_allocation" : null;
  }
  if (usage.quote_line_id) {
    return usage.quote_line_id === line.id ? "quote_line_id" : null;
  }
  if (line.catalog_item_id && usage.catalog_item_id && line.catalog_item_id === usage.catalog_item_id) {
    return "catalog_item_id";
  }
  return null;
}

function matchSivItemToSupplyLine(item, line, stockById) {
  if (item?.quote_line_id) {
    return item.quote_line_id === line.id ? "quote_line_id" : null;
  }
  const stock = stockById.get(item?.stock_item_id);
  const itemCatalogId = item?.catalog_item_id || stock?.catalog_item_id || null;
  if (line.catalog_item_id && itemCatalogId && itemCatalogId === line.catalog_item_id) {
    return "catalog_item_id";
  }
  return null;
}

function computeSupplyDeliveryForLine(line, deliveryEvidence) {
  const { usages, sivs, stockById, deliveries, v5AllocByUsage } = deliveryEvidence;
  const orderedMicro = toMicro(line.quantity) || 0;

  // 1. Verified, strictly line-linked customer delivery / acceptance evidence ONLY
  let deliveredMicro = 0;
  const evidenceRefs = [];
  const unverifiedDeliveryRefs = [];

  for (const dn of deliveries) {
    for (const dnLine of dn.lines || []) {
      if (dnLine.quote_line_id !== line.id) continue;
      const qtyMicro = toMicro(dnLine.delivered_quantity ?? dnLine.accepted_quantity ?? dnLine.quantity);
      if (!qtyMicro || qtyMicro <= 0) continue;
      if (isVerifiedCustomerDelivery(dn, dnLine)) {
        deliveredMicro += qtyMicro;
        evidenceRefs.push({
          type: "customer_delivery_note",
          id: dn.id,
          reference: dn.delivery_number || dn.id,
          quantity: fromMicro(qtyMicro),
          proof_ref: dnLine.proof_of_delivery_ref || dn.proof_of_delivery_ref || dn.pod_id || null,
          verified_at: dnLine.verified_at || dn.customer_accepted_at || dn.verified_at || null
        });
      } else {
        unverifiedDeliveryRefs.push({
          type: "unverified_delivery_note",
          id: dn.id,
          reference: dn.delivery_number || dn.id,
          status: dnLine.status || dn.status || "unverified",
          quantity: fromMicro(qtyMicro)
        });
      }
    }
  }

  // 2. Internal fulfillment progress from strictly line/catalog-matched material_usage & SIVs
  //    (NEVER counts as customer delivery and NEVER clears DELIVERY_EVIDENCE_MISSING).
  let internalFulfilledMicro = 0;
  const internalEvidenceRefs = [];
  const matchedUsages = [];

  for (const u of usages) {
    const basis = matchUsageToSupplyLine(u, line, v5AllocByUsage);
    if (!basis) continue;
    matchedUsages.push(u);
    const qtyMicro = toMicro(u.quantity_used);
    if (qtyMicro && qtyMicro > 0) {
      internalFulfilledMicro += qtyMicro;
      internalEvidenceRefs.push({
        type: "material_usage",
        id: u.id,
        reference: u.description || u.id,
        quantity: fromMicro(qtyMicro),
        link_basis: basis
      });
    }
  }

  const hasSivMaterialUsage = matchedUsages.some((u) => Number(u.siv_custody_drawn || 0) > 0);
  if (!hasSivMaterialUsage) {
    for (const siv of sivs) {
      for (const it of siv.items || []) {
        const basis = matchSivItemToSupplyLine(it, line, stockById);
        if (!basis) continue;
        const qtyMicro = toMicro(it.quantity_issued);
        if (qtyMicro && qtyMicro > 0) {
          internalFulfilledMicro += qtyMicro;
          internalEvidenceRefs.push({
            type: "store_issue_voucher",
            id: siv.id,
            reference: siv.siv_number || siv.id,
            quantity: fromMicro(qtyMicro),
            link_basis: basis
          });
        }
      }
    }
  }

  const orderedQty = fromMicro(orderedMicro) ?? 0;
  const deliveredQty = fromMicro(deliveredMicro) ?? 0;
  const outstandingMicro = Math.max(0, orderedMicro - deliveredMicro);
  const internalQty = fromMicro(internalFulfilledMicro) ?? 0;

  return {
    ordered_quantity: orderedQty,
    delivered_quantity: deliveredQty,
    outstanding_delivery_quantity: fromMicro(outstandingMicro) ?? 0,
    delivery_status: deliveredMicro === 0
      ? "missing_delivery_evidence"
      : (outstandingMicro > 0 ? "partial_delivery" : "delivered"),
    evidence_refs: evidenceRefs,
    unverified_delivery_refs: unverifiedDeliveryRefs,
    internal_fulfilled_quantity: internalQty,
    internal_fulfillment_status: internalFulfilledMicro === 0
      ? "none"
      : (internalFulfilledMicro < orderedMicro ? "partial_internal" : "internally_issued"),
    internal_evidence_refs: internalEvidenceRefs
  };
}

function collectUnmatchedSupplyRecords(supplyLines, deliveryEvidence) {
  const { usages, sivs, stockById, deliveries, v5AllocByUsage } = deliveryEvidence;
  const unmatchedInternalItems = [];
  const unmatchedDeliveryItems = [];

  for (const u of usages) {
    const matched = supplyLines.some((line) => matchUsageToSupplyLine(u, line, v5AllocByUsage));
    if (!matched) {
      unmatchedInternalItems.push({
        type: "material_usage",
        id: u.id,
        reference: u.description || u.id,
        catalog_item_id: u.catalog_item_id || null,
        quantity: Number(u.quantity_used || 0),
        reason: "No matching quote_line_id, v5_material_allocation, or catalog_item_id on order supply lines."
      });
    }
  }

  for (const siv of sivs) {
    for (const it of siv.items || []) {
      const stock = stockById.get(it.stock_item_id);
      const itemCatalogId = it.catalog_item_id || stock?.catalog_item_id || null;
      const matched = supplyLines.some((line) => matchSivItemToSupplyLine(it, line, stockById));
      if (!matched) {
        unmatchedInternalItems.push({
          type: "store_issue_voucher",
          id: siv.id,
          reference: siv.siv_number || siv.id,
          stock_item_id: it.stock_item_id || null,
          catalog_item_id: itemCatalogId,
          quantity: Number(it.quantity_issued || 0),
          reason: "Internal Store Issue Voucher item does not match any order supply line (unlinked or different item)."
        });
      }
    }
  }

  for (const dn of deliveries) {
    for (const dnLine of dn.lines || []) {
      const matched = Boolean(dnLine.quote_line_id && supplyLines.some((l) => l.id === dnLine.quote_line_id));
      if (!matched) {
        unmatchedDeliveryItems.push({
          type: "delivery_note_line",
          id: dn.id,
          reference: dn.delivery_number || dn.id,
          quote_line_id: dnLine.quote_line_id || null,
          quantity: Number(dnLine.delivered_quantity ?? dnLine.accepted_quantity ?? dnLine.quantity ?? 0),
          reason: "Delivery note line lacks a valid quote_line_id on this order."
        });
      }
    }
  }

  return { unmatchedInternalItems, unmatchedDeliveryItems };
}

export function buildFinanceOpenOrders(rawDb = {}, filters = {}) {
  const db = {
    quotes: [],
    quote_lines: [],
    purchase_orders: [],
    dispatch_cards: [],
    clients: [],
    users: [],
    invoices: [],
    invoice_lines: [],
    invoice_payments: [],
    invoice_credit_notes: [],
    legacy_invoice_drafts: [],
    v5_invoices: [],
    v5_invoice_lines: [],
    v5_invoice_source_consumption: [],
    v5_invoice_drafts: [],
    v5_amendment_dispatch_links: [],
    v5_material_allocations: [],
    v5_line_completions: [],
    field_worksheets: [],
    timesheets: [],
    daily_timesheets: [],
    contractor_log_sheets: [],
    worksheet_registers: [],
    material_usage: [],
    store_issue_vouchers: [],
    stock_items: [],
    delivery_notes: [],
    customer_deliveries: [],
    ...rawDb
  };
  const quotes = db.quotes || [];
  const allQuoteLines = db.quote_lines || [];
  const purchaseOrders = db.purchase_orders || [];
  const dispatches = db.dispatch_cards || [];
  const clients = db.clients || [];
  const users = db.users || [];
  const legacyInvoices = db.invoices || [];
  const legacyInvoiceLines = db.invoice_lines || [];
  const v5Invoices = db.v5_invoices || [];
  const v5InvoiceLines = db.v5_invoice_lines || [];
  const v5Consumptions = db.v5_invoice_source_consumption || [];
  const v5Drafts = db.v5_invoice_drafts || [];
  const legacyDrafts = db.legacy_invoice_drafts || [];
  const amendmentLinks = db.v5_amendment_dispatch_links || [];

  const clientMap = new Map(clients.map((c) => [c.id, c]));
  const userMap = new Map(users.map((u) => [u.id, u.name || u.email || u.id]));
  const dispatchById = new Map(dispatches.map((d) => [d.id, d]));

  // Map linked V5 amendment quote IDs back to parent dispatch quote
  const amendmentParentQuoteMap = new Map();
  for (const link of amendmentLinks) {
    const d = dispatchById.get(link.dispatch_card_id);
    if (d?.quotation_id && link.amendment_quote_id && link.amendment_quote_id !== d.quotation_id) {
      amendmentParentQuoteMap.set(link.amendment_quote_id, d.quotation_id);
    }
  }

  // Legacy draft issued_invoice_id -> dispatch / quotation lookup
  const legacyDraftByInvoiceId = new Map();
  for (const ld of legacyDrafts) {
    if (ld.issued_invoice_id) legacyDraftByInvoiceId.set(ld.issued_invoice_id, ld);
  }

  // Candidate quotes that represent top-level commercial orders
  const orderRootQuotes = quotes.filter((q) => {
    if (amendmentParentQuoteMap.has(q.id)) return false;
    if (!isDraftQuote(q)) return true;
    // Retain Draft only if financial/execution records exist against it
    return purchaseOrders.some((p) => p.quotation_id === q.id)
      || dispatches.some((d) => d.quotation_id === q.id)
      || legacyInvoices.some((inv) => inv.quotation_id === q.id);
  });

  const globalInvoiceOrderClaims = new Map(); // canonical key -> Set(order_id)
  const claimedInvoiceKeys = new Set();

  const registerCoverageRequiredFlag = Boolean(
    db.company_profile?.policy?.require_worksheet_register_coverage ||
    process.env.ORAC_REQUIRE_REGISTER_COVERAGE === "true"
  );

  const builtOrders = [];

  for (const quote of orderRootQuotes) {
    const orderDispatches = dedupeById(dispatches.filter((d) => d.quotation_id === quote.id));
    const orderDispatchIds = new Set(orderDispatches.map((d) => d.id));

    // Linked amendment quotes for this order's dispatches
    const linkedAmendmentLinks = amendmentLinks.filter((l) => orderDispatchIds.has(l.dispatch_card_id));
    const linkedAmendmentQuoteIds = [...new Set(linkedAmendmentLinks.map((l) => l.amendment_quote_id).filter(Boolean))];
    const orderQuotes = dedupeById([
      quote,
      ...linkedAmendmentQuoteIds.map((qid) => quotes.find((item) => item.id === qid)).filter(Boolean)
    ]);
    const orderQuoteIds = new Set(orderQuotes.map((q) => q.id));

    // PO resolution
    const candidatePos = dedupeById([
      ...purchaseOrders.filter((p) => orderQuoteIds.has(p.quotation_id)),
      ...purchaseOrders.filter((p) => p.id === quote.purchase_order_id || p.id === quote.commercial_acceptance_po_id),
      ...orderDispatches.map((d) => purchaseOrders.find((p) => p.id === d.purchase_order_id)).filter(Boolean),
      ...linkedAmendmentLinks.map((l) => purchaseOrders.find((p) => p.id === l.amendment_purchase_order_id)).filter(Boolean)
    ]).filter((p) => !["rejected", "cancelled"].includes(String(p.status || "").toLowerCase()));

    const primaryPo = purchaseOrders.find((p) => p.id === quote.commercial_acceptance_po_id && p.status === "verified")
      || candidatePos.find((p) => p.quotation_id === quote.id && p.status === "verified")
      || candidatePos.find((p) => p.quotation_id === quote.id)
      || candidatePos[0]
      || null;
    const orderPoIds = new Set(candidatePos.map((p) => p.id));

    // Quote lines
    const orderQuoteLines = [];
    for (const qItem of orderQuotes) {
      const qLines = allQuoteLines.filter((l) => l.quotation_id === qItem.id);
      for (const l of qLines) {
        orderQuoteLines.push({
          ...l,
          _quote: qItem,
          _is_amendment: qItem.id !== quote.id
        });
      }
    }
    const orderQuoteLineIds = new Set(orderQuoteLines.map((l) => l.id));

    const orderType = resolveOrderType(orderQuoteLines);
    const client = clientMap.get(quote.client_id) || null;
    const ownerName = quote.sales_owner_id ? (userMap.get(quote.sales_owner_id) || quote.sales_owner_id) : "Unassigned";
    const currency = quote.currency || "USD";

    // Approved work & worksheets (unique by worksheet ID — Approved Timesheet counted once)
    const orderWorksheets = dedupeById(
      (db.field_worksheets || []).filter((ws) => orderDispatchIds.has(ws.dispatch_card_id) && !ws.superseded_by)
    );
    const approvedWorksheets = orderWorksheets.filter((ws) => isEligibleForDb(db, ws));

    const regData = registerCoverageForOrder(db, orderQuotes, orderPoIds, orderDispatches, approvedWorksheets);
    const { department, department_source } = resolveDepartment(quote, orderDispatches, regData.matchedRegisters, orderType);

    // Collect Invoices (both V5 & Legacy), deduplicated strictly by record key
    const matchedV5Invoices = dedupeById(v5Invoices.filter((inv) => {
      if (orderDispatchIds.has(inv.dispatch_card_id) || orderPoIds.has(inv.purchase_order_id)) return true;
      return v5InvoiceLines.some((line) => line.invoice_id === inv.id && orderQuoteLineIds.has(line.quote_line_id));
    }));
    const matchedLegacyInvoices = dedupeById(legacyInvoices.filter((inv) => {
      const draft = legacyDraftByInvoiceId.get(inv.id);
      if (draft && (orderDispatchIds.has(draft.dispatch_card_id) || orderQuoteIds.has(draft.quotation_id) || orderPoIds.has(draft.purchase_order_id))) {
        return true;
      }
      return orderDispatchIds.has(inv.dispatch_card_id) || orderPoIds.has(inv.purchase_order_id) || orderQuoteIds.has(inv.quotation_id);
    }));

    const allOrderInvoices = [
      ...matchedV5Invoices.map((inv) => ({ path: "v5", raw: inv })),
      ...matchedLegacyInvoices.map((inv) => ({ path: "legacy", raw: inv }))
    ];

    const activeInvoicesOut = [];
    const voidedInvoicesOut = [];

    // Open drafts (excluded from issued totals!)
    const orderV5Drafts = dedupeById(v5Drafts.filter((d) =>
      (orderDispatchIds.has(d.dispatch_card_id) || orderPoIds.has(d.purchase_order_id)) &&
      String(d.status || "").toLowerCase() === "prepared" &&
      !v5Invoices.some((inv) => inv.draft_id === d.id)
    )).map((d) => ({
      id: d.id,
      path: "v5",
      status: d.status,
      net_cents: d.candidate?.pre_tax_total_cents ?? d.candidate?.grand_total_cents ?? null,
      net_amount: fromCents(d.candidate?.pre_tax_total_cents ?? d.candidate?.grand_total_cents),
      prepared_by: d.prepared_by || null,
      prepared_at: d.prepared_at || null,
      excluded_from_issued: true
    }));

    const orderLegacyDrafts = dedupeById(legacyDrafts.filter((d) =>
      (orderDispatchIds.has(d.dispatch_card_id) || orderQuoteIds.has(d.quotation_id) || orderPoIds.has(d.purchase_order_id)) &&
      String(d.status || "").toLowerCase() === "prepared" &&
      !d.issued_invoice_id
    )).map((d) => ({
      id: d.id,
      path: "legacy",
      status: d.status,
      net_cents: toCents(d.candidate?.total),
      net_amount: fromCents(toCents(d.candidate?.total)),
      prepared_by: d.prepared_by || null,
      prepared_at: d.prepared_at || null,
      excluded_from_issued: true
    }));

    const openDraftsOut = [...orderV5Drafts, ...orderLegacyDrafts];

    // Per-quote-line allocation accumulators
    const lineAllocations = new Map(orderQuoteLines.map((ql) => [ql.id, []]));
    const lineBilledCents = new Map(orderQuoteLines.map((ql) => [ql.id, 0]));
    const lineBilledMicro = new Map(orderQuoteLines.map((ql) => [ql.id, 0]));

    let orderReconciliationRequired = false;
    const reconciliationReasons = [];
    let hasUnknownInvoiceAmount = false;
    let hasUnallocatedMultiLineInvoice = false;
    const seenActiveInvoiceNumbers = new Set();

    for (const entry of allOrderInvoices) {
      const inv = entry.raw;
      const claimKey = `${entry.path}:${inv.id}`;
      claimedInvoiceKeys.add(claimKey);
      if (!globalInvoiceOrderClaims.has(claimKey)) globalInvoiceOrderClaims.set(claimKey, new Set());
      globalInvoiceOrderClaims.get(claimKey).add(quote.id);

      const invVoided = isVoided(inv);
      const invDraft = isDraftInvoice(inv);
      const netCents = entry.path === "v5"
        ? (Number.isInteger(inv.pre_tax_total_cents) ? inv.pre_tax_total_cents : (Number.isInteger(inv.grand_total_cents) ? inv.grand_total_cents : null))
        : toCents(inv.source === "pastel" ? inv.net_amount : inv.total_amount); // a recorded Pastel invoice keeps its tax apart

      if (invVoided) {
        voidedInvoicesOut.push({
          id: inv.id,
          invoice_number: inv.invoice_number || inv.id,
          path: entry.path,
          status: "voided",
          issue_date: formatIsoDay(inv.issued_at || inv.generated_at || inv.created_at),
          net_cents: netCents,
          net_amount: fromCents(netCents),
          excluded_from_issued: true
        });
        continue;
      }

      if (invDraft) {
        openDraftsOut.push({
          id: inv.id,
          invoice_number: inv.invoice_number || inv.id,
          path: entry.path,
          status: String(inv.status || "draft").toLowerCase(),
          net_cents: netCents,
          net_amount: fromCents(netCents),
          prepared_by: inv.prepared_by || inv.created_by || null,
          prepared_at: inv.created_at || null,
          excluded_from_issued: true
        });
        continue;
      }

      if (inv.invoice_number) {
        if (seenActiveInvoiceNumbers.has(inv.invoice_number)) {
          orderReconciliationRequired = true;
          reconciliationReasons.push(`Duplicate active invoice number ${inv.invoice_number} detected on order.`);
        }
        seenActiveInvoiceNumbers.add(inv.invoice_number);
      }

      let invRecRequired = false;
      let attributionStatus = "allocated";
      let attributionNote = null;
      const invLineTraces = [];

      if (netCents === null || netCents < 0) {
        hasUnknownInvoiceAmount = true;
        invRecRequired = true;
        orderReconciliationRequired = true;
        reconciliationReasons.push(`Invoice ${inv.invoice_number || inv.id} has an unknown or invalid amount.`);
      }

      if (entry.path === "v5") {
        const myLines = v5InvoiceLines.filter((l) => l.invoice_id === inv.id);
        const myConsumptions = v5Consumptions.filter((c) => c.invoice_id === inv.id);
        if (myLines.length === 0) {
          attributionStatus = "unallocated";
          invRecRequired = true;
          orderReconciliationRequired = true;
          hasUnallocatedMultiLineInvoice = orderQuoteLines.length > 1;
          attributionNote = `V5 invoice ${inv.invoice_number || inv.id} has no invoice lines recorded.`;
          reconciliationReasons.push(attributionNote);
        } else {
          for (const line of myLines) {
            const qtyMicro = Number.isInteger(line.quantity_micro_units) ? line.quantity_micro_units : (toMicro(line.quantity) || 0);
            const lineCents = Number.isInteger(line.pre_tax_total_cents) ? line.pre_tax_total_cents : null;
            const lineSources = myConsumptions
              .filter((c) => c.invoice_line_id === line.id || (c.quote_line_id === line.quote_line_id && !c.invoice_line_id))
              .map((c) => ({
                source_type: c.source_type,
                source_id: c.source_id,
                quantity: fromMicro(c.quantity_micro_units),
                quantity_micro_units: c.quantity_micro_units,
                register_id: c.register_id || null,
                register_reference: c.register_reference || null
              }));

            const traceEntry = {
              invoice_id: inv.id,
              invoice_number: inv.invoice_number || inv.id,
              quote_line_id: line.quote_line_id || null,
              description: line.description || line.quote_line_id || null,
              quantity: fromMicro(qtyMicro),
              quantity_micro_units: qtyMicro,
              net_cents: lineCents,
              net_amount: fromCents(lineCents),
              attribution_status: line.quote_line_id && orderQuoteLineIds.has(line.quote_line_id) ? "allocated" : "unallocated",
              sources: lineSources
            };
            invLineTraces.push(traceEntry);

            if (line.quote_line_id && orderQuoteLineIds.has(line.quote_line_id)) {
              lineAllocations.get(line.quote_line_id).push(traceEntry);
              if (lineCents !== null) {
                lineBilledCents.set(line.quote_line_id, lineBilledCents.get(line.quote_line_id) + lineCents);
              }
              lineBilledMicro.set(line.quote_line_id, lineBilledMicro.get(line.quote_line_id) + qtyMicro);
            } else {
              attributionStatus = "unallocated";
              invRecRequired = true;
              orderReconciliationRequired = true;
              hasUnallocatedMultiLineInvoice = orderQuoteLines.length > 1;
              attributionNote = `V5 invoice ${inv.invoice_number || inv.id} references unknown or missing quote line links.`;
              reconciliationReasons.push(attributionNote);
            }
          }
        }
      } else {
        // Legacy invoice attribution rules: never guess across multi-line orders without explicit quote_line_id!
        const myLines = legacyInvoiceLines.filter((l) => l.invoice_id === inv.id);
        const allLinesLinkedToOrder = myLines.length > 0 && myLines.every((l) => l.quote_line_id && orderQuoteLineIds.has(l.quote_line_id));
        const linesSumCents = myLines.reduce((sum, l) => sum + (toCents(l.line_total ?? l.amount) || 0), 0);
        const hasLineTotalMismatch = myLines.length > 0 && netCents !== null && Math.abs(linesSumCents - netCents) > 1;

        if (hasLineTotalMismatch) {
          invRecRequired = true;
          orderReconciliationRequired = true;
          reconciliationReasons.push(`Legacy invoice ${inv.invoice_number || inv.id} lines total differs from invoice total.`);
        }

        if (allLinesLinkedToOrder && !hasLineTotalMismatch) {
          for (const line of myLines) {
            const qtyMicro = toMicro(line.quantity) || 0;
            const lineCents = toCents(line.line_total ?? line.amount);
            const draft = legacyDraftByInvoiceId.get(inv.id);
            const sources = (draft?.candidate?.worksheet_ids || []).map((wsId) => ({
              source_type: "field_worksheet",
              source_id: wsId,
              quantity: null,
              register_id: draft?.candidate?.register_ids?.[0] || null
            }));
            const traceEntry = {
              invoice_id: inv.id,
              invoice_number: inv.invoice_number || inv.id,
              quote_line_id: line.quote_line_id,
              description: line.description || null,
              quantity: line.quantity !== undefined ? Number(line.quantity) : null,
              quantity_micro_units: qtyMicro,
              net_cents: lineCents,
              net_amount: fromCents(lineCents),
              attribution_status: "allocated",
              sources
            };
            invLineTraces.push(traceEntry);
            lineAllocations.get(line.quote_line_id).push(traceEntry);
            if (lineCents !== null) {
              lineBilledCents.set(line.quote_line_id, lineBilledCents.get(line.quote_line_id) + lineCents);
            }
            lineBilledMicro.set(line.quote_line_id, lineBilledMicro.get(line.quote_line_id) + qtyMicro);
          }
        } else {
          // Historical invoice missing line links -> ALWAYS flag for reconciliation!
          attributionStatus = "unallocated";
          invRecRequired = true;
          orderReconciliationRequired = true;
          const uniqueSingleLine = orderQuoteLines.length === 1 && !hasLineTotalMismatch;
          attributionNote = myLines.length === 0
            ? `Historical invoice ${inv.invoice_number || inv.id} has no invoice line links; reconciliation required.`
            : `Historical invoice ${inv.invoice_number || inv.id} lines lack quote_line_id links${uniqueSingleLine ? " (quote/PO attribution unique at order level; line link missing)" : " — cannot guess per-line split across multiple quote lines"}.`;
          reconciliationReasons.push(attributionNote);

          if (!uniqueSingleLine) {
            hasUnallocatedMultiLineInvoice = true;
          } else {
            // Unique single-line quote: preserve order/PO attribution safely while keeping the invoice flagged as unallocated/reconciliation required
            const onlyLine = orderQuoteLines[0];
            if (netCents !== null) {
              lineBilledCents.set(onlyLine.id, lineBilledCents.get(onlyLine.id) + netCents);
            }
            lineAllocations.get(onlyLine.id).push({
              invoice_id: inv.id,
              invoice_number: inv.invoice_number || inv.id,
              quote_line_id: onlyLine.id,
              description: myLines[0]?.description || "Legacy quote/PO total (missing quote_line_id link)",
              quantity: null,
              quantity_micro_units: null,
              net_cents: netCents,
              net_amount: fromCents(netCents),
              attribution_status: "unallocated",
              sources: []
            });
          }

          for (const line of myLines) {
            invLineTraces.push({
              invoice_id: inv.id,
              invoice_number: inv.invoice_number || inv.id,
              quote_line_id: line.quote_line_id || null,
              description: line.description || null,
              quantity: line.quantity !== undefined ? Number(line.quantity) : null,
              net_cents: toCents(line.line_total ?? line.amount),
              net_amount: fromCents(toCents(line.line_total ?? line.amount)),
              attribution_status: "unallocated",
              sources: []
            });
          }
        }
      }

      const legacySett = entry.path === "legacy" ? settlementSummary(db, inv) : null;
      const v5Sett = entry.path === "v5" ? v5InvoiceSettlement(db, inv, netCents) : null;
      const settCents = entry.path === "legacy"
        ? (legacySett ? {
            paid_cents: toCents(legacySett.paid_amount) || 0,
            credited_cents: toCents(legacySett.credited_amount) || 0,
            outstanding_cents: toCents(legacySett.outstanding_amount) || 0,
            payment_count: legacySett.payment_count || 0,
            credit_note_count: legacySett.credit_note_count || 0
          } : null)
        : v5Sett;

      activeInvoicesOut.push({
        id: inv.id,
        invoice_number: inv.invoice_number || inv.id,
        path: entry.path,
        status: inv.status || "issued",
        purchase_order_id: inv.purchase_order_id || null,
        dispatch_card_id: inv.dispatch_card_id || null,
        issue_date: formatIsoDay(inv.issued_at || inv.generated_at || inv.created_at),
        due_date: formatIsoDay(inv.due_date),
        currency,
        net_cents: netCents,
        net_amount: fromCents(netCents),
        paid_cents: settCents?.paid_cents ?? 0,
        paid_amount: fromCents(settCents?.paid_cents ?? 0),
        credited_cents: settCents?.credited_cents ?? 0,
        credited_amount: fromCents(settCents?.credited_cents ?? 0),
        outstanding_cents: settCents?.outstanding_cents ?? netCents,
        outstanding_amount: fromCents(settCents?.outstanding_cents ?? netCents),
        settlement_status: invoiceSettlementStatus(inv, settCents),
        accounting_status: inv.pastel_document_number ? `Pastel #${inv.pastel_document_number}` : "Review only",
        line_attribution_status: attributionStatus,
        reconciliation_required: invRecRequired,
        attribution_note: attributionNote,
        lines: invLineTraces
      });
    }

    // Order approved total
    let approvedCents = null;
    if (orderQuoteLines.length > 0) {
      let sum = 0;
      let allLinesValid = true;
      for (const ql of orderQuoteLines) {
        const qNet = resolveQuoteNetCents(ql._quote, orderQuoteLines.filter((item) => item.quotation_id === ql.quotation_id));
        if (qNet === null) allLinesValid = false;
      }
      if (allLinesValid) {
        for (const qItem of orderQuotes) {
          const qls = orderQuoteLines.filter((l) => l.quotation_id === qItem.id);
          sum += resolveQuoteNetCents(qItem, qls) || 0;
        }
        approvedCents = sum;
      }
    } else {
      const qCents = resolveQuoteNetCents(quote, []);
      approvedCents = qCents !== null ? qCents : (primaryPo ? toCents(primaryPo.po_amount) : null);
    }

    const poApprovedCents = candidatePos.length > 0
      ? candidatePos.filter((p) => p.status === "verified").reduce((sum, p) => sum + (toCents(p.po_amount) || 0), 0)
      : null;

    if (approvedCents === null && poApprovedCents !== null && poApprovedCents > 0) {
      approvedCents = poApprovedCents;
    }
    // A client's amended PO changes how much may be invoiced, while the quotation keeps its own lines. A PO starts equal to
    // the quotation total, so the approved amount moves by the same proportion and keeps the quotation's share of tax.
    const [firstClientAmendment] = (db.po_amendments || []).filter((item) => item.source === "client_document" && item.purchase_order_id === primaryPo?.id);
    const originalPoCents = toCents(firstClientAmendment?.previous_amount);
    if (originalPoCents > 0 && approvedCents !== null) approvedCents = Math.round((approvedCents * toCents(primaryPo.po_amount)) / originalPoCents);

    const issuedCents = hasUnknownInvoiceAmount
      ? null
      : activeInvoicesOut.reduce((sum, inv) => sum + (inv.net_cents || 0), 0);

    const paidCents = activeInvoicesOut.reduce((sum, inv) => sum + (inv.paid_cents || 0), 0);
    const creditedCents = activeInvoicesOut.reduce((sum, inv) => sum + (inv.credited_cents || 0), 0);
    const outstandingCents = activeInvoicesOut.reduce((sum, inv) => sum + (inv.outstanding_cents || 0), 0);

    const isOrderCancelled = isCancelled(quote) || (Boolean(primaryPo) && candidatePos.every(isCancelled));
    if (isOrderCancelled && activeInvoicesOut.length > 0) {
      orderReconciliationRequired = true;
      reconciliationReasons.push("Cancelled quotation has active non-voided invoice history.");
    }

    const remainingCents = (approvedCents !== null && issuedCents !== null)
      ? Math.max(0, approvedCents - issuedCents)
      : null;
    const overbilledCents = (approvedCents !== null && issuedCents !== null && issuedCents > approvedCents)
      ? issuedCents - approvedCents
      : 0;

    if (overbilledCents > 0) {
      orderReconciliationRequired = true;
      reconciliationReasons.push(`Issued amount exceeds approved amount by ${currency} ${fromCents(overbilledCents).toFixed(2)}.`);
    }

    // Delivery & Service Evidence inspection
    const deliveryEvidence = collectMaterialDeliveryEvidence(db, orderDispatches, orderPoIds, orderQuoteIds);
    const supplyLinesOnly = orderQuoteLines.filter(isSupplyLine);
    const { unmatchedInternalItems, unmatchedDeliveryItems } = collectUnmatchedSupplyRecords(supplyLinesOnly, deliveryEvidence);

    const lineSummaries = orderQuoteLines.map((ql) => {
      const supply = isSupplyLine(ql);
      const lineApprovedNet = lineApprovedCents(ql);
      const allocs = lineAllocations.get(ql.id) || [];
      const lineHasUnallocatedMulti = hasUnallocatedMultiLineInvoice;
      const lineIssuedCents = lineHasUnallocatedMulti ? null : (lineBilledCents.get(ql.id) || 0);
      const lineRemainingCents = (lineApprovedNet !== null && lineIssuedCents !== null)
        ? Math.max(0, lineApprovedNet - lineIssuedCents)
        : null;
      const orderedMicro = toMicro(ql.quantity);
      const billedMicro = lineHasUnallocatedMulti ? null : (lineBilledMicro.get(ql.id) || 0);
      const remainingQty = (orderedMicro !== null && billedMicro !== null)
        ? fromMicro(Math.max(0, orderedMicro - billedMicro))
        : null;

      let lineEvidence = null;
      if (supply) {
        lineEvidence = computeSupplyDeliveryForLine(ql, deliveryEvidence);
      } else {
        // Service line: match worksheets mapped to line or order
        const lineSheets = approvedWorksheets.filter((w) => w.quote_line_id === ql.id || (!w.quote_line_id && orderQuoteLines.filter((x) => !isSupplyLine(x)).length === 1));
        const approvedHours = lineSheets.reduce((sum, w) => sum + (Number(w.hours) || 0), 0);
        const uncoveredCount = lineSheets.filter((w) => !regData.coverageByWorksheetId.has(w.id)).length;
        const legacyTimesheetHours = orderDispatches.reduce(
          (sum, d) => sum + countedTimesheets(db, d.id).reduce((s2, ts) => s2 + (Number(ts.hours_logged) || 0), 0),
          0
        );
        lineEvidence = {
          approved_worksheet_count: lineSheets.length,
          approved_hours: approvedHours || (orderQuoteLines.length === 1 ? legacyTimesheetHours : 0),
          uncovered_worksheet_count: uncoveredCount,
          completion_recorded: ["fixed", "minimum_hours"].includes(ql.pricing_basis)
            ? (db.v5_line_completions || []).some((c) => c.quote_line_id === ql.id)
            : null
        };
      }

      let lineStatus = "unbilled";
      if (lineHasUnallocatedMulti) {
        lineStatus = "reconciliation_required";
      } else if (lineIssuedCents !== null && lineApprovedNet !== null) {
        if (lineIssuedCents === 0) lineStatus = "unbilled";
        else if (lineIssuedCents >= lineApprovedNet) lineStatus = "fully_billed";
        else lineStatus = "partially_billed";
      }

      return {
        quote_line_id: ql.id,
        quotation_id: ql.quotation_id,
        quote_number: ql._quote.quote_number || ql.quotation_id,
        is_amendment_line: ql._is_amendment,
        description: ql.description || ql.id,
        pricing_basis: ql.pricing_basis || (supply ? "material" : "hourly"),
        unit_of_measure: ql.unit_of_measure || (supply ? "each" : "h"),
        ordered_quantity: Number.isFinite(Number(ql.quantity)) ? Number(ql.quantity) : null,
        unit_price_cents: lineUnitPriceCents(ql),
        unit_price: fromCents(lineUnitPriceCents(ql)),
        approved_net_cents: lineApprovedNet,
        approved_net_amount: fromCents(lineApprovedNet),
        issued_quantity: billedMicro !== null ? fromMicro(billedMicro) : null,
        issued_net_cents: lineIssuedCents,
        issued_net_amount: fromCents(lineIssuedCents),
        remaining_quantity: remainingQty,
        remaining_net_cents: lineRemainingCents,
        remaining_net_amount: fromCents(lineRemainingCents),
        line_status: lineStatus,
        evidence: lineEvidence,
        allocations: allocs
      };
    });

    // Consolidated Order-level Exceptions & Evidence Status
    const exceptions = [];
    const addException = (code, severity, message, blocking = true) => {
      if (exceptions.some((e) => e.code === code && e.message === message)) return;
      exceptions.push({ code, severity, message, blocking });
    };

    const poVerified = Boolean(primaryPo && primaryPo.status === "verified" && String(primaryPo.po_reference || "").trim() && Number(primaryPo.po_amount) > 0);
    if (!isOrderCancelled && !poVerified) {
      addException("VERIFIED_PO_REQUIRED", "blocker", "Verified customer PO reference and amount are required.", true);
    }
    if (candidatePos.some((p) => p.requires_amendment)) {
      addException("PO_AMENDMENT_REQUIRED", "blocker", "Logged work or variance exceeds the verified PO and requires an approved PO amendment.", true);
    }

    // Legacy readiness blockers across order dispatches (never hide real gate codes)
    for (const d of orderDispatches) {
      const legacyBlock = !quote.v5_commercial_workflow ? invoiceReadinessBlock(db, d) : null;
      if (legacyBlock && legacyBlock.code !== "QUOTE_NOT_READY_FOR_INVOICE") {
        // Ignore APPROVED_WORKSHEET_REQUIRED / supply-delivery gate duplicates when supply line evaluation computes them per line below
        if (!(orderType === "supply" && ["APPROVED_WORKSHEET_REQUIRED", "DELIVERY_EVIDENCE_MISSING", "INVOICE_EXCEEDS_VERIFIED_DELIVERY"].includes(legacyBlock.code))) {
          addException(legacyBlock.code, "blocker", legacyBlock.message, true);
        }
      }
    }

    // Supply delivery checks & Wave 2 workflow gap tracking
    let totalOrderedSupplyQty = 0;
    let totalDeliveredSupplyQty = 0;
    let totalInternalFulfilledQty = 0;
    const missingWorkflows = [];
    const addMissingWorkflow = (code, targetWave, workflow, message) => {
      if (missingWorkflows.some((w) => w.code === code)) return;
      missingWorkflows.push({
        code,
        target_wave: targetWave,
        workflow,
        supported_in_orac_core: false,
        status: "missing_workflow_wave_2",
        message
      });
    };

    if (orderType === "supply" || orderType === "mixed") {
      for (const ls of lineSummaries) {
        if (!isSupplyLine({ pricing_basis: ls.pricing_basis })) continue;
        totalOrderedSupplyQty += Number(ls.ordered_quantity || 0);
        totalDeliveredSupplyQty += Number(ls.evidence?.delivered_quantity || 0);
        totalInternalFulfilledQty += Number(ls.evidence?.internal_fulfilled_quantity || 0);
        if (ls.evidence?.delivery_status === "missing_delivery_evidence" && (ls.remaining_net_cents === null || ls.remaining_net_cents > 0)) {
          const internalProgress = Number(ls.evidence?.internal_fulfilled_quantity || 0);
          const detail = internalProgress > 0
            ? `Internal stock/material fulfillment recorded (${internalProgress} of ${ls.ordered_quantity ?? "?"}), but 0 of ${ls.ordered_quantity ?? "?"} has verified customer delivery/acceptance evidence — customer Delivery Note / POD workflow required in Wave 2 before invoicing.`
            : `Supply line "${ls.description}": 0 of ${ls.ordered_quantity ?? "?"} has verified customer delivery/acceptance evidence — customer Delivery Note / POD workflow required in Wave 2 before invoicing.`;
          addException("DELIVERY_EVIDENCE_MISSING", "blocker", detail, true);
          addMissingWorkflow(
            "CUSTOMER_DELIVERY_EVIDENCE_WORKFLOW",
            "Wave 2",
            "Customer Delivery Note / POD & Line-Linked Acceptance",
            "Verified, line-linked customer Delivery Note / POD workflow is unavailable in ORAC core and is recorded for Wave 2."
          );
        } else if (ls.evidence?.delivery_status === "partial_delivery") {
          addException(
            "PARTIAL_DELIVERY_EVIDENCE",
            "warning",
            `Supply line "${ls.description}": ${ls.evidence.delivered_quantity} of ${ls.ordered_quantity} verified customer delivered (${ls.evidence.outstanding_delivery_quantity} outstanding).`,
            false
          );
        }
      }
      if (unmatchedInternalItems.length > 0 || unmatchedDeliveryItems.length > 0) {
        addException(
          "UNLINKED_FULFILLMENT_EVIDENCE",
          "warning",
          `${unmatchedInternalItems.length} internal stock/usage item(s) and ${unmatchedDeliveryItems.length} delivery line(s) do not match order supply lines and cannot verify customer delivery.`,
          false
        );
      }
    }

    // Service Timesheet + Register coverage + Overlap checks
    if ((orderType === "service" || orderType === "mixed") && !isOrderCancelled && (remainingCents === null || remainingCents > 0)) {
      const legacyDirectTsCount = orderDispatches.reduce((s, d) => s + countedTimesheets(db, d.id).length, 0);
      if (approvedWorksheets.length === 0 && legacyDirectTsCount === 0) {
        addException("APPROVED_TIMESHEET_MISSING", "blocker", "At least one Supervisor-approved Timesheet is required for billing.", true);
      }
      if (regData.uncoveredWorksheetIds.length > 0) {
        addException(
          "REGISTER_COVERAGE_MISSING",
          "blocker",
          `${regData.uncoveredWorksheetIds.length} approved Timesheet(s) (${regData.uncoveredWorksheetIds.join(", ")}) lack approved Sales worksheet register coverage.`,
          true
        );
      }
      for (const overlap of regData.unresolvedOverlaps) {
        addException(
          overlap.code || "UNRESOLVED_OVERLAP_EXCEPTION",
          "blocker",
          `${overlap.message} Resolve or acknowledge overlap in ${overlap.register_reference} before issuing.`,
          true
        );
      }
    }

    if (orderReconciliationRequired) {
      for (const reason of [...new Set(reconciliationReasons)]) {
        addException("RECONCILIATION_REQUIRED", "warning", reason, true);
      }
    }

    if (creditedCents > 0) {
      addException(
        "CREDIT_NOTE_HEADROOM_LOCKED",
        "info",
        `Credit notes of ${currency} ${fromCents(creditedCents).toFixed(2)} recorded against issued invoices. Per M-6, credit notes do not automatically restore remaining order headroom without an approved correction.`,
        false
      );
    }

    // Status classification across decoupled dimensions
    let evidenceStatus = "ready";
    if (!poVerified) evidenceStatus = "missing_po";
    else if (exceptions.some((e) => e.code === "UNRESOLVED_OVERLAP_EXCEPTION" || OVERLAP_EXCEPTION_CODES.has(e.code))) evidenceStatus = "overlap_blocked";
    else if (exceptions.some((e) => e.code === "DELIVERY_EVIDENCE_MISSING")) evidenceStatus = "missing_delivery_evidence";
    else if (exceptions.some((e) => e.code === "APPROVED_TIMESHEET_MISSING" || e.code === "LEGACY_RATE_ENTRY_REQUIRED" || e.code === "KIOSK_REVIEW_PENDING")) evidenceStatus = "missing_timesheet";
    else if (exceptions.some((e) => e.code === "REGISTER_COVERAGE_MISSING")) evidenceStatus = registerCoverageRequiredFlag ? "missing_register_coverage" : "partial_evidence";
    else if (exceptions.some((e) => e.code === "PARTIAL_DELIVERY_EVIDENCE")) evidenceStatus = "partial_evidence";
    else if (exceptions.some((e) => e.blocking && e.code !== "RECONCILIATION_REQUIRED")) evidenceStatus = "blocked";

    let billingStatus = "unbilled";
    if (isOrderCancelled && activeInvoicesOut.length === 0) billingStatus = "cancelled";
    else if (hasUnknownInvoiceAmount || (orderReconciliationRequired && remainingCents === null)) billingStatus = "reconciliation_required";
    else if (overbilledCents > 0) billingStatus = "overbilled";
    else if (activeInvoicesOut.length === 0) billingStatus = "unbilled";
    else if (remainingCents === 0) billingStatus = "fully_billed";
    else billingStatus = "partially_billed";

    let settlementStatus = "unbilled";
    if (activeInvoicesOut.length > 0) {
      if (outstandingCents === 0 && paidCents > 0) settlementStatus = "paid";
      else if (creditedCents > 0 && paidCents === 0 && outstandingCents === 0) settlementStatus = "credited";
      else if (paidCents > 0) settlementStatus = "partially_paid";
      else if (creditedCents > 0) settlementStatus = "credited_partial";
      else settlementStatus = "unpaid";
    }

    let orderStatus = "open";
    if (billingStatus === "cancelled") orderStatus = "cancelled";
    else if (orderReconciliationRequired && (billingStatus === "reconciliation_required" || hasUnallocatedMultiLineInvoice)) orderStatus = "reconciliation_required";
    else if (billingStatus === "fully_billed" && settlementStatus === "paid" && !orderReconciliationRequired) orderStatus = "fully_billed";
    else if (billingStatus === "partially_billed") orderStatus = "partially_billed";
    else if (billingStatus === "fully_billed") orderStatus = "fully_billed";
    else if (evidenceStatus === "ready" && (remainingCents === null || remainingCents > 0)) orderStatus = "ready";
    else if (exceptions.some((e) => e.blocking)) orderStatus = "blocked";

    const isOpen = billingStatus !== "cancelled" && (
      orderReconciliationRequired ||
      billingStatus !== "fully_billed" ||
      settlementStatus !== "paid" ||
      openDraftsOut.length > 0
    );

    const exportReconciliationStatus = orderReconciliationRequired
      ? "reconciliation_required"
      : (activeInvoicesOut.some((i) => Boolean(i.accounting_status && i.accounting_status !== "Review only")) ? "pastel_referenced" : (activeInvoicesOut.length > 0 ? "review_only" : "not_exported"));

    let nextAction = "Review order state";
    if (orderReconciliationRequired) nextAction = "Reconcile invoice links / totals";
    else if (!poVerified && !isOrderCancelled) nextAction = "Verify customer PO";
    else if (evidenceStatus === "overlap_blocked") nextAction = "Resolve worksheet register overlap";
    else if (evidenceStatus === "missing_delivery_evidence") nextAction = "Record delivery evidence";
    else if (evidenceStatus === "missing_timesheet") nextAction = "Capture approved Timesheet";
    else if (evidenceStatus === "missing_register_coverage") nextAction = "Cover Timesheet in Sales register";
    else if (billingStatus === "partially_billed" && evidenceStatus !== "ready") nextAction = "Review outstanding evidence before invoicing";
    else if (billingStatus === "partially_billed") nextAction = "Review remaining balance for invoicing";
    else if (billingStatus === "unbilled" && evidenceStatus === "ready") nextAction = "Prepare invoice draft";
    else if (billingStatus === "fully_billed" && outstandingCents > 0) nextAction = `Collect ${currency} ${fromCents(outstandingCents).toFixed(2)}`;
    else if (billingStatus === "fully_billed" && settlementStatus === "paid") nextAction = "Closed — fully billed and settled";
    else if (billingStatus === "cancelled") nextAction = "Cancelled";

    const uniqueApprovedHours = approvedWorksheets.reduce((sum, w) => sum + (Number(w.hours) || 0), 0);

    builtOrders.push({
      order_id: quote.id,
      quote_id: quote.id,
      quote_number: quote.quote_number || quote.id,
      quote_revision: quote.revision_number ?? quote.version ?? (quote.revision_of_quote_id ? 1 : 0),
      quote_status: quote.status || null,
      commercial_mode: quote.v5_commercial_workflow ? "v5" : "legacy",
      department,
      department_source,
      order_type: orderType,
      received_date: formatIsoDay(primaryPo?.date_received || primaryPo?.created_at || quote.created_at),
      client_id: quote.client_id || null,
      client_name: client?.name || quote.client_id || "Unknown Client",
      account_code: client?.account_code || client?.customer_code || null,
      owner_id: quote.sales_owner_id || null,
      owner_name: ownerName,
      purchase_order: primaryPo ? {
        id: primaryPo.id,
        po_reference: primaryPo.po_reference || primaryPo.id,
        status: primaryPo.status || null,
        approved_amount_cents: toCents(primaryPo.po_amount),
        approved_amount: fromCents(toCents(primaryPo.po_amount)),
        requires_amendment: Boolean(primaryPo.requires_amendment)
      } : null,
      po_reference: primaryPo?.po_reference || null,
      dispatch_ids: orderDispatches.map((d) => d.id),
      dispatch_numbers: orderDispatches.map((d) => d.dispatch_number || d.id),
      currency,
      amount_known: approvedCents !== null && issuedCents !== null,
      approved_net_cents: approvedCents,
      approved_net_amount: fromCents(approvedCents),
      issued_net_cents: issuedCents,
      issued_net_amount: fromCents(issuedCents),
      remaining_net_cents: remainingCents,
      remaining_net_amount: fromCents(remainingCents),
      overbilled_cents: overbilledCents,
      overbilled_amount: fromCents(overbilledCents),
      credited_cents: creditedCents,
      credited_amount: fromCents(creditedCents),
      paid_cents: paidCents,
      paid_amount: fromCents(paidCents),
      outstanding_cents: outstandingCents,
      outstanding_amount: fromCents(outstandingCents),
      order_status: orderStatus,
      evidence_status: evidenceStatus,
      billing_status: billingStatus,
      settlement_status: settlementStatus,
      export_reconciliation_status: exportReconciliationStatus,
      is_open: isOpen,
      reconciliation_required: orderReconciliationRequired,
      credit_restores_headroom: false,
      next_action: nextAction,
      evidence_summary: {
        po_verified: poVerified,
        approved_worksheet_count: approvedWorksheets.length,
        approved_hours: uniqueApprovedHours,
        register_count: regData.matchedRegisters.filter((r) => String(r.status || "").toLowerCase() === "approved").length,
        uncovered_worksheet_ids: regData.uncoveredWorksheetIds,
        unresolved_overlap_count: regData.unresolvedOverlaps.length,
        supply_ordered_quantity: totalOrderedSupplyQty,
        supply_delivered_quantity: totalDeliveredSupplyQty,
        supply_internal_fulfilled_quantity: totalInternalFulfilledQty,
        unmatched_internal_fulfillment_count: unmatchedInternalItems.length,
        unmatched_delivery_count: unmatchedDeliveryItems.length
      },
      missing_workflows: missingWorkflows,
      unmatched_internal_items: unmatchedInternalItems,
      unmatched_delivery_items: unmatchedDeliveryItems,
      exceptions,
      invoices: activeInvoicesOut,
      invoice_numbers: activeInvoicesOut.map((inv) => inv.invoice_number),
      open_drafts: openDraftsOut,
      voided_invoices: voidedInvoicesOut,
      lines: lineSummaries
    });
  }

  // Flag multi-order ambiguous claims if any invoice claimed twice
  for (const order of builtOrders) {
    for (const inv of order.invoices) {
      const claimKey = `${inv.path}:${inv.id}`;
      if ((globalInvoiceOrderClaims.get(claimKey)?.size || 0) > 1) {
        inv.reconciliation_required = true;
        order.reconciliation_required = true;
        order.order_status = "reconciliation_required";
        order.exceptions.push({
          code: "RECONCILIATION_REQUIRED",
          severity: "blocker",
          blocking: true,
          message: `Invoice ${inv.invoice_number} matched more than one commercial order and requires Finance reconciliation.`
        });
      }
    }
  }

  // Surface any orphaned / unattributed invoices missing PO/dispatch/quote order links
  const legacyUnattributedInvoices = [];
  for (const inv of legacyInvoices) {
    if (isVoided(inv) || isDraftInvoice(inv)) continue;
    const claimKey = `legacy:${inv.id}`;
    if (claimedInvoiceKeys.has(claimKey)) continue;
    const cents = toCents(inv.total_amount);
    legacyUnattributedInvoices.push({
      id: inv.id,
      invoice_number: inv.invoice_number || inv.id,
      path: "legacy",
      status: inv.status || "issued",
      purchase_order_id: inv.purchase_order_id || null,
      dispatch_card_id: inv.dispatch_card_id || null,
      quotation_id: inv.quotation_id || null,
      issue_date: formatIsoDay(inv.issued_at || inv.generated_at || inv.created_at),
      currency: "USD",
      net_cents: cents,
      net_amount: fromCents(cents),
      reconciliation_required: true,
      line_attribution_status: "unallocated",
      reason: "Historical invoice cannot be linked to an existing quotation, verified PO, or dispatch card."
    });
  }
  for (const inv of v5Invoices) {
    if (isVoided(inv) || isDraftInvoice(inv)) continue;
    const claimKey = `v5:${inv.id}`;
    if (claimedInvoiceKeys.has(claimKey)) continue;
    const cents = Number.isInteger(inv.pre_tax_total_cents) ? inv.pre_tax_total_cents : (inv.grand_total_cents ?? null);
    legacyUnattributedInvoices.push({
      id: inv.id,
      invoice_number: inv.invoice_number || inv.id,
      path: "v5",
      status: inv.status || "issued",
      purchase_order_id: inv.purchase_order_id || null,
      dispatch_card_id: inv.dispatch_card_id || null,
      quotation_id: null,
      issue_date: formatIsoDay(inv.issued_at || inv.created_at),
      currency: inv.currency || "USD",
      net_cents: cents,
      net_amount: fromCents(cents),
      reconciliation_required: true,
      line_attribution_status: "unallocated",
      reason: "V5 invoice cannot be linked to an existing quotation, verified PO, or dispatch card."
    });
  }

  // Filter options derived before applying query filters
  const departments = [...new Set(builtOrders.map((o) => o.department).filter(Boolean))].sort();
  const currencies = [...new Set(builtOrders.map((o) => o.currency).filter(Boolean))].sort();

  // Apply explicit server-side filters
  const deptFilter = String(filters.department || "").trim().toLowerCase();
  const billingFilter = String(filters.billing_status || "").trim().toLowerCase();
  const evidenceFilter = String(filters.evidence_status || "").trim().toLowerCase();
  const currencyFilter = String(filters.currency || "").trim().toUpperCase();
  const queryFilter = String(filters.q || "").trim().toLowerCase();
  const reconOnly = filters.reconciliation_only === true || String(filters.reconciliation_only || "").toLowerCase() === "true";
  const openOnly = filters.open_only === true || String(filters.open_only || "").toLowerCase() === "true";

  const filteredOrders = builtOrders.filter((order) => {
    if (deptFilter && deptFilter !== "all" && order.department.toLowerCase() !== deptFilter) return false;
    if (billingFilter && billingFilter !== "all" && order.billing_status.toLowerCase() !== billingFilter) return false;
    if (evidenceFilter && evidenceFilter !== "all" && order.evidence_status.toLowerCase() !== evidenceFilter) return false;
    if (currencyFilter && currencyFilter !== "ALL" && order.currency.toUpperCase() !== currencyFilter) return false;
    if (reconOnly && !order.reconciliation_required) return false;
    if (openOnly && !order.is_open) return false;
    if (queryFilter) {
      const haystack = [
        order.order_id,
        order.quote_number,
        order.client_name,
        order.account_code,
        order.po_reference,
        order.department,
        ...order.invoice_numbers,
        ...order.dispatch_numbers
      ].filter(Boolean).join(" ").toLowerCase();
      if (!haystack.includes(queryFilter)) return false;
    }
    return true;
  });

  // Sort: reconciliation/blocked/partially billed open orders first, then received date desc
  filteredOrders.sort((a, b) => {
    if (a.is_open !== b.is_open) return a.is_open ? -1 : 1;
    const da = a.received_date || "";
    const dbDate = b.received_date || "";
    if (da !== dbDate) return dbDate.localeCompare(da);
    return String(a.quote_number).localeCompare(String(b.quote_number));
  });

  // Group totals strictly by currency
  const totalsByCurrency = {};
  for (const order of filteredOrders) {
    const cur = order.currency || "USD";
    if (!totalsByCurrency[cur]) {
      totalsByCurrency[cur] = {
        currency: cur,
        order_count: 0,
        open_count: 0,
        reconciliation_required_count: 0,
        approved_net_cents: 0,
        issued_net_cents: 0,
        remaining_net_cents: 0,
        credited_cents: 0,
        paid_cents: 0,
        outstanding_cents: 0,
        has_unknown_amounts: false
      };
    }
    const bucket = totalsByCurrency[cur];
    bucket.order_count += 1;
    if (order.is_open) bucket.open_count += 1;
    if (order.reconciliation_required) bucket.reconciliation_required_count += 1;

    const countsForApprovedBacklog = order.billing_status !== "cancelled";
    if (countsForApprovedBacklog) {
      if (order.approved_net_cents !== null) bucket.approved_net_cents += order.approved_net_cents;
      else bucket.has_unknown_amounts = true;

      if (order.remaining_net_cents !== null) bucket.remaining_net_cents += order.remaining_net_cents;
      else bucket.has_unknown_amounts = true;
    }
    if (order.issued_net_cents !== null) bucket.issued_net_cents += order.issued_net_cents;
    else bucket.has_unknown_amounts = true;

    bucket.credited_cents += order.credited_cents || 0;
    bucket.paid_cents += order.paid_cents || 0;
    bucket.outstanding_cents += order.outstanding_cents || 0;
  }

  for (const bucket of Object.values(totalsByCurrency)) {
    bucket.approved_net_amount = fromCents(bucket.approved_net_cents);
    bucket.issued_net_amount = fromCents(bucket.issued_net_cents);
    bucket.remaining_net_amount = fromCents(bucket.remaining_net_cents);
    bucket.credited_amount = fromCents(bucket.credited_cents);
    bucket.paid_amount = fromCents(bucket.paid_cents);
    bucket.outstanding_amount = fromCents(bucket.outstanding_cents);
  }

  const gapMap = new Map();
  for (const o of filteredOrders) {
    for (const mw of o.missing_workflows || []) {
      if (!gapMap.has(mw.code)) {
        gapMap.set(mw.code, {
          code: mw.code,
          target_wave: mw.target_wave,
          workflow: mw.workflow,
          supported_in_orac_core: mw.supported_in_orac_core,
          status: mw.status,
          message: mw.message,
          affected_order_count: 0,
          affected_quote_numbers: []
        });
      }
      const entry = gapMap.get(mw.code);
      entry.affected_order_count += 1;
      entry.affected_quote_numbers.push(o.quote_number);
    }
  }

  return {
    generated_at: new Date().toISOString(),
    register_coverage_enforced: registerCoverageRequiredFlag,
    summary: {
      total_orders: filteredOrders.length,
      open_orders: filteredOrders.filter((o) => o.is_open).length,
      partially_billed_orders: filteredOrders.filter((o) => o.billing_status === "partially_billed").length,
      fully_billed_orders: filteredOrders.filter((o) => o.billing_status === "fully_billed").length,
      blocked_orders: filteredOrders.filter((o) => o.evidence_status !== "ready" && o.billing_status !== "fully_billed" && o.billing_status !== "cancelled").length,
      reconciliation_required_orders: filteredOrders.filter((o) => o.reconciliation_required).length,
      unattributed_invoice_count: legacyUnattributedInvoices.length,
      missing_wave2_workflow_orders: filteredOrders.filter((o) => (o.missing_workflows || []).length > 0).length
    },
    wave2_workflow_gaps: [...gapMap.values()],
    totals_by_currency: totalsByCurrency,
    filter_options: {
      departments,
      currencies,
      billing_statuses: ["unbilled", "partially_billed", "fully_billed", "overbilled", "reconciliation_required", "cancelled"],
      evidence_statuses: ["ready", "partial_evidence", "missing_po", "missing_delivery_evidence", "missing_timesheet", "missing_register_coverage", "overlap_blocked", "blocked"]
    },
    orders: filteredOrders,
    legacy_unattributed_invoices: legacyUnattributedInvoices
  };
}

function csvCell(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }
  let text = String(value ?? "").replace(/\r?\n/g, " ");
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function exportFinanceOpenOrdersCsv(db = {}, filters = {}) {
  const result = buildFinanceOpenOrders(db, filters);
  const headers = [
    "order_id",
    "quote_number",
    "quote_revision",
    "department",
    "received_date",
    "client_id",
    "client_name",
    "account_code",
    "po_reference",
    "order_type",
    "currency",
    "approved_net_amount",
    "issued_net_amount",
    "remaining_net_amount",
    "credited_amount",
    "paid_amount",
    "outstanding_amount",
    "invoice_numbers",
    "invoice_count",
    "open_draft_count",
    "evidence_status",
    "billing_status",
    "settlement_status",
    "export_reconciliation_status",
    "reconciliation_required",
    "internal_fulfilled_quantity",
    "customer_delivered_quantity",
    "missing_workflows",
    "exceptions"
  ];

  const rows = result.orders.map((order) => [
    order.order_id,
    order.quote_number,
    order.quote_revision,
    order.department,
    order.received_date || "",
    order.client_id || "",
    order.client_name,
    order.account_code || "",
    order.po_reference || "",
    order.order_type,
    order.currency,
    order.approved_net_amount !== null ? Number(order.approved_net_amount.toFixed(2)) : "",
    order.issued_net_amount !== null ? Number(order.issued_net_amount.toFixed(2)) : "",
    order.remaining_net_amount !== null ? Number(order.remaining_net_amount.toFixed(2)) : "",
    Number((order.credited_amount ?? 0).toFixed(2)),
    Number((order.paid_amount ?? 0).toFixed(2)),
    order.outstanding_amount !== null ? Number(order.outstanding_amount.toFixed(2)) : "",
    order.invoice_numbers.join("; "),
    order.invoices.length,
    order.open_drafts.length,
    order.evidence_status,
    order.billing_status,
    order.settlement_status,
    order.export_reconciliation_status,
    order.reconciliation_required ? "true" : "false",
    order.evidence_summary?.supply_internal_fulfilled_quantity ?? 0,
    order.evidence_summary?.supply_delivered_quantity ?? 0,
    (order.missing_workflows || []).map((w) => `${w.target_wave}: ${w.code}`).join(" | "),
    order.exceptions.map((e) => `${e.code}: ${e.message}`).join(" | ")
  ]);

  const csv = [headers.join(","), ...rows.map((r) => r.map(csvCell).join(","))].join("\n");
  return {
    csv,
    summary: result.summary,
    totals_by_currency: result.totals_by_currency,
    row_count: rows.length
  };
}
