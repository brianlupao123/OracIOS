// Sales Quotations - pure UI helpers (no React, no network).
// These only shape what the UI shows and sends. The lifecycle, permissions and
// tenancy are enforced by the server (see backend/src/stateMachine.js and
// backend/src/schemas.js); nothing here is a security control. Anything this
// file cannot safely resolve on its own (catalog pricing, equipment labels)
// is left out rather than guessed - see ROLE_OWNER_DECISIONS in the delivery
// packet for why.

// Mirrors backend/src/stateMachine.js `allowedTransitions`. Kept here only so
// the UI can decide which buttons to show; the server is the sole authority
// and re-validates every one of these on receipt.
export const QUOTE_STATUSES = Object.freeze([
  "Draft", "Sent", "Approved_Pending_PO", "PO_Verified", "Field_Dispatch", "Invoiced", "Cancelled"
]);

export const APPROVED_UNITS_OF_MEASURE = Object.freeze([
  "hours", "days", "metres", "m2", "m²", "m3", "m³", "kg", "tonnes", "each", "lot", "set",
  "litres", "km", "trips", "shifts", "weeks", "months", "bags", "rolls", "pairs"
]);

export const CANONICAL_UNITS_OF_MEASURE = Object.freeze([
  "hours", "days", "metres", "m²", "m³", "kg", "tonnes", "each", "lot", "set",
  "litres", "km", "trips", "shifts", "weeks", "months", "bags", "rolls", "pairs"
]);

export const COST_TYPES = Object.freeze([
  "labour", "material", "equipment", "transport"
]);

export const ITEM_TYPES = Object.freeze([
  "standard", "optional", "provisional_sum"
]);

export const TAX_STATUSES = Object.freeze([
  "taxable", "zero-rated", "exempt", "unconfigured", "provisional"
]);

export const DEFAULT_PROVISIONAL_VAT_RATE = 0.15;
export const PROVISIONAL_VAT_NOTICE = "Provisional — accountant confirmation required";
export const APPROVAL_THRESHOLD_USD = 5000;
export const CLIENT_VISIBLE_QUOTE_STATUSES = Object.freeze([
  "Sent", "Approved_Pending_PO", "PO_Verified", "Field_Dispatch", "Invoiced"
]);


const STATUS_LABELS = Object.freeze({
  Draft: "Draft",
  Sent: "Sent",
  Approved_Pending_PO: "Approved, pending PO",
  PO_Verified: "PO verified",
  Field_Dispatch: "Dispatched",
  Invoiced: "Invoiced",
  Cancelled: "Cancelled"
});

export const quoteStatusLabel = (status) => STATUS_LABELS[status] || String(status || "\u2014");

// A quote can only be edited or cancelled while it is still Draft (see
// quoteController.updateQuote / cancelQuote). Sending requires a client and
// at least one priced line (stateMachine.js validateTransition "Sent").
export function quoteActionsFor(quote) {
  const isDraft = quote?.status === "Draft";
  return {
    // A saved revision is never edited: a further change is another revision.
    canEdit: isDraft && !quote?.v5_commercial_workflow,
    canCancel: isDraft,
    canSend: isDraft
  };
}

// Mirrors the server's separation-of-duties check in stateMachine.js
// (validateTransition, target "Approved_Pending_PO") for UI purposes only:
// a Sales actor cannot approve the quote they personally sent. The server
// re-checks this independently and is the sole authority - this only decides
// whether to show the button. Admin/Operations approving is never blocked
// here; a quote with no recorded sent_by (sent before this field existed)
// is treated as approvable, matching the server's fail-safe-for-legacy-data
// behaviour.
export function canApproveQuote(quote, actor) {
  if (quote?.status !== "Sent") return false;
  if (!actor) return false;
  if (!["Admin", "Management", "Sales"].includes(actor.role)) return false;
  if (actor.role === "Sales" && quote.sent_by && quote.sent_by === actor.id) return false;
  const totalCents = Number.isInteger(quote.grand_total_cents)
    ? quote.grand_total_cents
    : Math.round(Number(quote.total_amount || 0) * 100);
  const isAboveThreshold = totalCents > 500000;
  const hasDiscount = Number(quote.discount_percent || 0) > 0;
  if ((isAboveThreshold || hasDiscount) && !["Management", "Admin"].includes(actor.role)) {
    return false;
  }
  return true;
}


export function canDispatchQuote(quote, actor) {
  if (quote?.status !== "PO_Verified") return false;
  if (!actor) return false;
  return ["Admin", "Operations"].includes(actor.role);
}

export const canSendQuote = (quote, lineCount) => quote?.status === "Draft" && Boolean(quote?.client_id) && lineCount > 0;

// Mirrors ROUTE_ACCESS's own comment in accessPolicy.js: Admin and Sales only.
// Management has view/approve access to the "/quotations" route but cannot
// create, edit, send or cancel a quote - the server enforces this independently.
export const canCreateQuote = (role) => ["Admin", "Sales"].includes(role);

export const EMPTY_QUOTE_LINE = Object.freeze({
  description: "",
  quantity: 1,
  unit_price: 0,
  unit_of_measure: "each",
  cost_type: "material",
  resource_role: "",
  work_package_id: "wp_01",
  item_type: "standard"
});

export function lineTotal(line) {
  const quantity = Number(line?.quantity);
  const unitPrice = Number(line?.unit_price);
  if (!Number.isFinite(quantity) || !Number.isFinite(unitPrice)) return 0;
  return quantity * unitPrice;
}

export function quoteTotal(lines) {
  return (Array.isArray(lines) ? lines : []).reduce((sum, line) => sum + lineTotal(line), 0);
}

// Returns a message for the first problem found, or "" when the form is
// ready to send to the server. This is a convenience check only - the
// server (CreateQuoteSchema / UpdateQuoteSchema) is authoritative and
// re-validates independently.
export function validateQuoteForm(form) {
  if (!form?.client_id) return "Choose the client this quotation is for.";
  const lines = Array.isArray(form.lines) ? form.lines : [];
  if (lines.length === 0) return "Add at least one line item.";
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const description = String(line?.description ?? "").trim();
    if (!description) return `Line ${index + 1}: enter a description.`;
    const quantity = Number(line?.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) return `Line ${index + 1}: quantity must be greater than zero.`;
    const unitPrice = Number(line?.unit_price);
    if (!Number.isFinite(unitPrice) || unitPrice < 0) return `Line ${index + 1}: unit price cannot be negative.`;
  }
  return "";
}

// Builds a CreateQuoteSchema-shaped body from a fixed whitelist. Anything
// else on `form` (id, status, sent_by, created_by, quote_number, totals,
// timestamps...) is never copied - those fields are server-owned.
export function buildCreateQuotePayload(form = {}) {
  const payload = { client_id: String(form.client_id || ""), lines: buildLinesPayload(form.lines) };
  const equipmentTagId = String(form.equipment_tag_id || "").trim();
  if (equipmentTagId) payload.equipment_tag_id = equipmentTagId;
  // A website enquiry has no client yet. Its link is added once Sales has chosen the client.
  const sourceLeadId = String(form.source_lead_id || (payload.client_id && form.unlinked_lead_id) || "").trim();
  if (sourceLeadId) payload.source_lead_id = sourceLeadId;
  if (form.currency) payload.currency = form.currency;
  else if (form.tax_status || form.work_packages || form.scope_summary) payload.currency = "USD";
  if (form.tax_status) payload.tax_status = form.tax_status;
  if (form.applied_tax_rate !== undefined && form.applied_tax_rate !== null) payload.applied_tax_rate = Number(form.applied_tax_rate);
  if (form.discount_percent !== undefined && Number(form.discount_percent) > 0) payload.discount_percent = Number(form.discount_percent);
  if (form.validity_days !== undefined && form.validity_days !== 30) payload.validity_days = Number(form.validity_days);
  if (form.scope_summary) payload.scope_summary = String(form.scope_summary).trim();
  if (form.assumptions) payload.assumptions = String(form.assumptions).trim();
  if (form.work_packages && form.work_packages.length > 0) {
    payload.work_packages = form.work_packages.map((wp, idx) => ({
      id: wp.id || `wp_${String(idx + 1).padStart(2, "0")}`,
      title: wp.title || wp.name || `Work Package ${idx + 1}`,
      name: wp.name || wp.title || `Work Package ${idx + 1}`,
      code: wp.code || `WP-${String(idx + 1).padStart(2, "0")}`,
      sequence: Number(wp.sequence) || (idx + 1)
    }));
  }
  return payload;
}

// Builds an UpdateQuoteSchema-shaped body. client_id is deliberately omitted:
// the server's UpdateQuoteSchema does not accept it, and a quote's client is
// not editable after creation.
export function buildUpdateQuotePayload(form = {}) {
  const payload = { lines: buildLinesPayload(form.lines) };
  const equipmentTagId = String(form.equipment_tag_id || "").trim();
  if (equipmentTagId) payload.equipment_tag_id = equipmentTagId;
  if (form.tax_status) payload.tax_status = form.tax_status;
  if (form.applied_tax_rate !== undefined && form.applied_tax_rate !== null) payload.applied_tax_rate = Number(form.applied_tax_rate);
  // Always sent, zero included: the server keeps the old discount when it is left out.
  if (form.discount_percent !== undefined) payload.discount_percent = Number(form.discount_percent) || 0;
  if (form.validity_days !== undefined) payload.validity_days = Number(form.validity_days) || 30;
  if (form.scope_summary !== undefined) payload.scope_summary = String(form.scope_summary || "").trim() || null;
  if (form.assumptions !== undefined) payload.assumptions = String(form.assumptions || "").trim() || null;
  if (form.work_packages && form.work_packages.length > 0) {
    payload.work_packages = form.work_packages.map((wp, idx) => ({
      id: wp.id || `wp_${String(idx + 1).padStart(2, "0")}`,
      title: wp.title || wp.name || `Work Package ${idx + 1}`,
      name: wp.name || wp.title || `Work Package ${idx + 1}`,
      code: wp.code || `WP-${String(idx + 1).padStart(2, "0")}`,
      sequence: Number(wp.sequence) || (idx + 1)
    }));
  }
  return payload;
}

// How the invoice steps will bill a revised line: hours by approved hours, materials by what was used, and anything
// else (a day, a trip, a lot) once, when the Supervisor confirms the work.
function lineBilling(line) {
  if (line.unit_of_measure === "hours") {
    return line.pricing_basis === "minimum_hours"
      ? { pricing_basis: "minimum_hours", planned_hours: line.planned_hours ?? null }
      : { pricing_basis: "hourly" };
  }
  return line.cost_type === "material"
    ? { pricing_basis: "material" }
    : { pricing_basis: "fixed", completion_rule: "supervisor_confirmed_timesheet" };
}

// A revision sends the whole quotation again with the changes made and the reason. The client, site and equipment
// stay those of the original.
export function buildRevisionPayload(form = {}) {
  const { discount_percent, validity_days, scope_summary, assumptions, work_packages, lines } = buildUpdateQuotePayload(form);
  return {
    reason: String(form.revision_reason || "").trim(),
    lines: lines.map((line, index) => ({ ...line, ...lineBilling({ ...form.lines[index], ...line }) })),
    discount_percent, validity_days, scope_summary, assumptions,
    ...(work_packages ? { work_packages } : {})
  };
}

// Whitelists exactly the fields QuoteLineSchema accepts. catalog_item_id is
// intentionally always null from this UI: Sales cannot read the catalog
// collection (see ROLE_OWNER_DECISIONS #C-1), so every line here is a plain,
// manually-priced line rather than a linked catalog item.
function buildLinesPayload(lines) {
  return (Array.isArray(lines) ? lines : []).map((line) => {
    const item = {
      catalog_item_id: null,
      description: String(line?.description ?? "").trim(),
      quantity: Number(line?.quantity) || 0,
      unit_price: Number(line?.unit_price) || 0
    };
    if (line?.unit_of_measure) item.unit_of_measure = line.unit_of_measure;
    if (line?.cost_type) item.cost_type = line.cost_type;
    if (line?.resource_role && line.resource_role !== "-") item.resource_role = String(line.resource_role).trim();
    if (line?.work_package_id) item.work_package_id = line.work_package_id;
    if (line?.item_type) item.item_type = line.item_type;
    if (line?.rate_item_key) item.rate_item_key = line.rate_item_key;
    if (line?.rate_item_key && line?.rate_source_line_id) item.rate_source_line_id = line.rate_source_line_id;
    if (!line?.rate_item_key && line?.item_source_type && line.item_source_type !== "price_list") {
      item.item_source_type = line.item_source_type;
      if (line.item_source_id) item.item_source_id = line.item_source_id;
    }
    return item;
  });
}

// ── Items on a line ─────────────────────────────────────────────────────────
export const quoteItemKey = (item) => `${item.type}:${item.id}`;

export function quoteItemKeyOfLine(line) {
  if (line?.rate_source_line_id) return "saved";
  if (line?.rate_item_key) return `price_list:${line.rate_item_key}`;
  return line?.item_source_type && line.item_source_type !== "other" ? `${line.item_source_type}:${line.item_source_id}` : "";
}

// Choosing an item fills in its details. Only an approved price list fills in a price: for any other item the price
// goes back to zero, so a price typed for one item can never stay behind on another.
export function applyQuoteItem(line, item) {
  const priced = item.type === "price_list";
  return {
    ...line,
    rate_item_key: priced ? item.id : "", rate_source_line_id: "",
    item_source_type: item.type, item_source_id: priced ? "" : item.id, item_code: item.code || "",
    description: item.description, unit_of_measure: item.unit_of_measure, cost_type: item.cost_type,
    resource_role: item.resource_role || "", unit_price: priced ? item.unit_price : 0,
    unit_to_check: item.unit_to_check || ""
  };
}

// "Other": nothing is filled in. What Sales already typed stays, but not the price of the item it replaces.
export function chooseOtherItem(line) {
  const hadItem = Boolean(quoteItemKeyOfLine(line));
  return {
    ...line, rate_item_key: "", rate_source_line_id: "", item_source_type: "other", item_source_id: "", item_code: "", unit_to_check: "",
    ...(hadItem ? { unit_price: 0 } : {})
  };
}

const sameText = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
const knownUnit = (unit) => CANONICAL_UNITS_OF_MEASURE.find((name) => sameText(name, unit)) || "";

// Fills in lines the client worded exactly as one item's code or description, in the same unit. Anything less certain
// is left for Sales to choose.
export function matchRequestedItems(lines, items) {
  return lines.map((line) => {
    if (!line.requested_text || line.item_source_type || line.rate_item_key) return line;
    const found = items.filter((item) => (sameText(item.code, line.description) || sameText(item.description, line.description))
      && (!line.requested_unit || sameText(item.unit_of_measure, line.requested_unit)));
    return found.length === 1 ? applyQuoteItem(line, found[0]) : line;
  });
}

// The client asked in one unit and the line is priced in another: the quantity must be checked.
export const unitDiffers = (line) => Boolean(line?.requested_unit && !sameText(line.requested_unit, line.unit_of_measure));

// Plain answer to "where did this price come from?" for a saved line. Lines saved before this was kept say nothing.
export function priceSourceLabel(line) {
  if (line?.rate_book_code) return `Price list ${line.rate_book_code}, version ${line.rate_book_version_number}`;
  if (line?.rate_book_version_id) return "Approved price list";
  return line?.price_source === "typed" ? "Price typed by Sales" : "";
}

const companyKey = (name) => String(name || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ")
  .replace(/\b(pvt|private|ltd|limited)\b/g, " ").replace(/\s+/g, " ").trim();

// The one client whose name is the same as the company on an enquiry, ignoring capitals and "(Pvt) Ltd".
export function clientNamed(clients, companyName) {
  const wanted = companyKey(companyName);
  const found = wanted ? (clients || []).filter((client) => companyKey(client.name) === wanted) : [];
  return found.length === 1 ? found[0] : null;
}

function linesFromLead(lead, description) {
  const items = Array.isArray(lead?.requested_items) ? lead.requested_items : [];
  if (!items.length) return [{ ...EMPTY_QUOTE_LINE, description: description.slice(0, 200) }];
  return items.map((item) => ({
    ...EMPTY_QUOTE_LINE,
    description: String(item.description || "").slice(0, 200),
    quantity: item.quantity || 1,
    unit_of_measure: knownUnit(item.unit) || EMPTY_QUOTE_LINE.unit_of_measure,
    requested_unit: item.unit || "",
    requested_text: `${item.quantity ? [item.quantity, item.unit].filter(Boolean).join(" ") : "quantity not given"} · ${item.description}`
  }));
}

export function prefillFromLead(lead, { linkSource = false } = {}) {
  const description = String(lead?.service_need || "");
  return {
    client_id: lead?.client_id || "",
    equipment_tag_id: lead?.equipment_tag_id || "",
    lines: linesFromLead(lead, description),
    ...(linkSource && lead?.id && lead.client_id
      ? { source_lead_id: lead.id, scope_summary: description.slice(0, 2000) }
      : {})
  };
}

// Plain 2-decimal amount with no currency symbol. The codebase does not
// declare a single currency (ClientPortalPage prefixes "R"), so no symbol is
// invented here - see ROLE_OWNER_DECISIONS #C-5.
export function formatAmount(value) {
  const n = Number(value);
  return (Number.isFinite(n) ? n : 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatUSD(value) {
  const n = Number(value);
  const safe = Number.isFinite(n) ? n : 0;
  return '$' + safe.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function calculateQuoteBreakdown(lines = [], discountPercent = 0, taxStatus = "provisional", appliedTaxRate = 0.15) {
  let preTax = 0;
  for (const line of lines) {
    if ((line?.item_type || "standard") === "standard") {
      preTax += (Number(line?.quantity) || 0) * (Number(line?.unit_price) || 0);
    }
  }
  const discount = preTax * ((Number(discountPercent) || 0) / 100);
  const netSubtotal = Math.max(0, preTax - discount);
  let taxRate = 0;
  if (taxStatus === "taxable" || taxStatus === "provisional") {
    taxRate = appliedTaxRate != null ? Number(appliedTaxRate) : DEFAULT_PROVISIONAL_VAT_RATE;
  }
  const tax = netSubtotal * taxRate;
  const grandTotal = netSubtotal + tax;
  return { preTax, discount, netSubtotal, taxRate, tax, grandTotal };
}
