import { countedTimesheets } from "./timesheetReview.js";
import { formatBusinessDate, hashCsv } from "./businessTimezone.js";
import { toCents, fromCents } from "./quoteCalculation.js";

export const PASTEL_BATCH_STATUSES = Object.freeze([
  "exported_awaiting_reconciliation",
  "reconciled",
  "failed"
]);

export const PASTEL_BATCH_MODES = Object.freeze([
  "test_company_rehearsal",
  "production_staged"
]);

export const DEFAULT_PASTEL_CODE_MAPPING = Object.freeze({
  tax_codes: {
    unconfigured: "",
    "zero-rated": "",
    exempt: "",
    taxable: "",
    provisional: ""
  },
  tax_rates: {},
  gl_accounts: {
    "SALES-SERVICE": "",
    "SALES-MATERIALS": "",
    "SALES-EQUIPMENT": "",
    "SALES-TRANSPORT": ""
  },
  default_cost_center: "",
  home_currency: ""
});

export const SAGE_PARTNER_FORMAT_VERSION = "sage-partner-customer-v3";

export const SAGE_PARTNER_HEADER_COLUMNS = Object.freeze([
  "RecordType", "DocumentNumber", "Deleted", "PrintStatus", "CustomerCode",
  "Period", "Date", "OrderNumber", "Inclusive", "Discount",
  "Message1", "Message2", "Message3", "Address1", "Address2", "Address3",
  "Address4", "Address5", "SalesAnalysis", "SettlementTerms", "DocumentDate",
  "Telephone", "Fax", "ContactPerson", "ExchangeRate", "FreightMethod",
  "ShipDeliver", "AdditionalCosts", "EmailStatus"
]);

export const SAGE_PARTNER_DETAIL_COLUMNS = Object.freeze([
  "RecordType", "CostExcl", "Quantity", "UnitExcl", "UnitIncl",
  "Unit", "TaxType", "DiscType", "DiscPct", "ItemOrGlCode",
  "Description", "LineType", "ProjectCode", "Store"
]);

function fail(status, code, message, details = {}) {
  return Object.assign(new Error(message), { status, code, details });
}

function cleanText(value, fallback = "") {
  return String(value ?? fallback).trim();
}

function csvEscape(value) {
  let text = String(value ?? "");
  if (typeof value !== "number" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function sageDateDDMMYYYY(isoValue) {
  const biz = formatBusinessDate(isoValue);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(biz)) return "";
  const [y, m, d] = biz.split("-");
  return `${d}/${m}/${y}`;
}

function validTerms(rule) {
  return ["invoice_date", "month_end"].includes(rule?.basis) &&
    Number.isSafeInteger(rule.days) && rule.days >= 0 && rule.days <= 9999;
}

// Partner's header column U is Payment Due on customer invoices. Column T
// is a settlement code, not a count of days. Calculate using calendar days.
function paymentSchedule(inv, mapping) {
  const issued = formatBusinessDate(inv.date_iso);
  const recorded = inv.raw_invoice.due_date;
  const invalid = () => fail(409, "PASTEL_DUE_DATE_INVALID",
    `Check the payment due date on invoice ${inv.invoice_number}. It must be a valid date on or after issue.`);
  let due, basis, days = null;
  if (recorded != null && recorded !== "") {
    if (typeof recorded !== "string" || !/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(recorded) ||
        !formatBusinessDate(recorded.slice(0, 10))) throw invalid();
    due = formatBusinessDate(recorded);
    basis = "recorded";
  } else {
    const rule = mapping.customer_terms[inv.client_id];
    if (!validTerms(rule)) {
      throw fail(409, "PASTEL_PAYMENT_TERMS_REQUIRED",
        "No payment due date on the invoice. Ask Admin to set this customer's payment terms in Sage Pastel settings.");
    }
    ({ basis, days } = rule);
    const date = new Date(issued + "T00:00:00Z");
    if (!Number.isFinite(date.valueOf())) throw invalid();
    if (basis === "month_end") date.setUTCMonth(date.getUTCMonth() + 1, 0);
    date.setUTCDate(date.getUTCDate() + days);
    due = date.toISOString().slice(0, 10);
  }
  if (!issued || !due || due < issued || !sageDateDDMMYYYY(due)) throw invalid();
  return { sage_due_date: sageDateDDMMYYYY(due), due_date_basis: basis, payment_days: days };
}

function parseBatchMode(value, fallback = "test_company_rehearsal") {
  const mode = cleanText(value ?? fallback);
  if (!PASTEL_BATCH_MODES.includes(mode)) {
    throw fail(400, "PASTEL_BATCH_MODE_INVALID", "Choose a supported Pastel batch target.");
  }
  return mode;
}

function mappingKey(mode) {
  return mode === "test_company_rehearsal" ? "pastel_rehearsal_mapping" : "pastel_mapping";
}

export function getPastelMappingConfig(db, mode = "production_staged") {
  const custom = db.company_profile?.[mappingKey(mode)] || {};
  // Earlier saves copied the complete example chart, even for a customer-only change.
  // Retain those entries for reference until Admin explicitly maps the target.
  const legacy = !custom.mapping_version && custom.home_currency && custom.gl_accounts && custom.tax_codes;
  const configured = legacy ? {} : custom;
  return {
    mapping_version: 2,
    ...(legacy ? { previous_settings: {
      home_currency: custom.home_currency, gl_accounts: custom.gl_accounts,
      tax_codes: custom.tax_codes, tax_rates: custom.tax_rates
    } } : custom.previous_settings ? { previous_settings: custom.previous_settings } : {}),
    tax_codes: { ...DEFAULT_PASTEL_CODE_MAPPING.tax_codes, ...configured.tax_codes },
    tax_rates: { ...configured.tax_rates },
    gl_accounts: { ...DEFAULT_PASTEL_CODE_MAPPING.gl_accounts, ...configured.gl_accounts },
    customer_codes: { ...(custom.customer_codes || {}) },
    customer_terms: { ...configured.customer_terms },
    default_cost_center: cleanText(custom.default_cost_center || DEFAULT_PASTEL_CODE_MAPPING.default_cost_center),
    home_currency: cleanText(configured.home_currency).toUpperCase()
  };
}

export function updatePastelMappingConfig(db, store, actor, payload) {
  const mode = parseBatchMode(payload?.mode, "production_staged");
  const key = mappingKey(mode);
  const current = getPastelMappingConfig(db, mode);
  if (payload?.customer_codes && typeof payload.customer_codes === "object") {
    for (const [clientId, accountCode] of Object.entries(payload.customer_codes)) {
      const client = (db.clients || []).find((c) => c.id === clientId);
      if (!client) throw fail(404, "CLIENT_NOT_FOUND", `Client '${clientId}' not found for Pastel code mapping.`);
      const trimmed = cleanText(accountCode).toUpperCase();
      if (!/^[A-Z0-9_-]{1,6}$/.test(trimmed)) {
        throw fail(400, "PASTEL_CUSTOMER_CODE_INVALID", `Customer code '${accountCode}' must be 1–6 uppercase letters, digits, dashes, or underscores.`);
      }
      current.customer_codes[clientId] = trimmed;
    }
  }
  if (payload?.customer_terms !== undefined) {
    if (!payload.customer_terms || typeof payload.customer_terms !== "object" || Array.isArray(payload.customer_terms)) {
      throw fail(400, "PASTEL_PAYMENT_TERMS_INVALID", "Provide payment terms by customer.");
    }
    for (const [id, rule] of Object.entries(payload.customer_terms)) {
      if (!(db.clients || []).some(client => client.id === id)) throw fail(404, "CLIENT_NOT_FOUND", "Unknown customer for payment terms.");
      if (rule === null) delete current.customer_terms[id];
      else {
        if (!validTerms(rule)) throw fail(400, "PASTEL_PAYMENT_TERMS_INVALID",
          "Choose invoice date or month end and enter a whole number of days from 0 to 9999.");
        current.customer_terms[id] = { basis: rule.basis, days: rule.days };
      }
    }
  }
  if (payload?.gl_accounts && typeof payload.gl_accounts === "object") {
    for (const [key, glCode] of Object.entries(payload.gl_accounts)) {
      const trimmed = cleanText(glCode);
      if (!Object.hasOwn(current.gl_accounts, key)) throw fail(400, "PASTEL_GL_KEY_INVALID", "Choose a supported sales account.");
      if (glCode === "") {
        current.gl_accounts[key] = "";
        continue;
      }
      if (!/^[A-Z0-9_/-]{1,15}$/i.test(trimmed)) throw fail(400, "PASTEL_GL_CODE_INVALID", `GL mapping for '${key}' must contain 1–15 letters, digits, dashes, underscores or slashes.`);
      current.gl_accounts[cleanText(key)] = trimmed;
    }
  }
  if (payload?.tax_codes && typeof payload.tax_codes === "object") {
    for (const [status, taxCode] of Object.entries(payload.tax_codes)) {
      const code = cleanText(taxCode);
      if (!Object.hasOwn(current.tax_codes, status)) throw fail(400, "PASTEL_TAX_STATUS_INVALID", "Choose a supported tax status.");
      if (taxCode === "") {
        current.tax_codes[status] = "";
        continue;
      }
      if (!/^(0[0-9]|[12][0-9]|30)$/.test(code)) {
        throw fail(400, "PASTEL_TAX_CODE_INVALID", "Pastel tax codes must be between 00 and 30.");
      }
      current.tax_codes[cleanText(status)] = code;
    }
  }

  for (const [code, rate] of Object.entries(payload?.tax_rates || {})) {
    if (!/^(0[0-9]|[12][0-9]|30)$/.test(code) ||
        typeof rate !== "number" || !Number.isFinite(rate) || rate < 0 || rate > 1 || (code === "00" && rate !== 0)) {
      throw fail(400, "PASTEL_TAX_RATE_INVALID", "Enter a valid Pastel tax code and a fractional rate from 0 to 1.");
    }
    current.tax_rates[code] = rate;
  }

  for (const [status, code] of Object.entries(current.tax_codes)) {
    if (!code) continue;
    if (!Object.hasOwn(payload?.tax_codes || {}, status) && !Object.hasOwn(payload?.tax_rates || {}, code)) continue;
    const rate = current.tax_rates[code];
    if (typeof rate !== "number" || !Number.isFinite(rate)) {
      throw fail(400, "PASTEL_TAX_MAPPING_MISSING", "Set the rate for every mapped Pastel tax code.");
    }
    if (["zero-rated", "exempt", "unconfigured"].includes(cleanText(status)) && rate !== 0) {
      throw fail(400, "PASTEL_ZERO_TAX_REQUIRED", "Zero-rated, exempt and unconfigured tax statuses require a zero rate.");
    }
  }

  if (payload?.home_currency !== undefined) {
    const currency = cleanText(payload.home_currency).toUpperCase();
    if (payload.home_currency !== "" && !/^[A-Z]{3}$/.test(currency)) {
      throw fail(400, "PASTEL_HOME_CURRENCY_INVALID", "Enter the three-letter currency for the target Pastel company.");
    }
    current.home_currency = currency;
  }

  db.company_profile ||= {};
  const before = JSON.parse(JSON.stringify(db.company_profile[key] || null));
  if (mode === "production_staged") {
    for (const client of db.clients || []) {
      if (Object.hasOwn(payload?.customer_codes || {}, client.id)) {
        client.pastel_account_code = current.customer_codes[client.id];
      }
    }
  }
  db.company_profile[key] = current;
  store.audit(db, actor, "company_profile", key, "PASTEL_MAPPING_UPDATED", before, current);
  return JSON.parse(JSON.stringify(current));
}

function resolveClientCustomerCode(db, clientId, mapping, mode) {
  const client = (db.clients || []).find((c) => c.id === clientId);
  const companyCode = mode === "production_staged" ? client?.pastel_account_code : "";
  const mappedCode = Object.hasOwn(mapping.customer_codes, clientId) ? mapping.customer_codes[clientId] : "";
  const code = cleanText(companyCode || mappedCode);
  return { client, code };
}

function collectUnifiedIssuedInvoices(db) {
  const out = [];
  for (const inv of db.invoices || []) {
    if (inv.source === "pastel") continue; // issued in Pastel and only recorded here: never sent back
    if (String(inv.status || "").toLowerCase() === "voided" || String(inv.status || "").toLowerCase() === "draft") continue;
    const po = (db.purchase_orders || []).find((item) => item.id === inv.purchase_order_id);
    const dispatch = (db.dispatch_cards || []).find((item) => item.id === inv.dispatch_card_id);
    const quote = (db.quotes || []).find((item) => item.id === (po?.quotation_id || dispatch?.quotation_id));
    const lines = (db.invoice_lines || []).filter((item) => item.invoice_id === inv.id);
    out.push({
      invoice_source: "legacy",
      invoice_id: inv.id,
      invoice_number: inv.invoice_number || inv.id,
      date_iso: inv.invoice_date || inv.generated_at || inv.created_at || "",
      client_id: quote?.client_id || inv.client_id || null,
      po_reference: po?.po_reference || "",
      quote,
      raw_invoice: inv,
      lines
    });
  }

  for (const v5Inv of db.v5_invoices || []) {
    if (String(v5Inv.status || "").toLowerCase() !== "issued") continue;
    const po = (db.purchase_orders || []).find((item) => item.id === v5Inv.purchase_order_id);
    const dispatch = (db.dispatch_cards || []).find((item) => item.id === v5Inv.dispatch_card_id);
    const quote = (db.quotes || []).find((item) => item.id === (po?.quotation_id || dispatch?.quotation_id));
    const lines = (db.v5_invoice_lines || []).filter((item) => item.invoice_id === v5Inv.id);
    out.push({
      invoice_source: "v5",
      invoice_id: v5Inv.id,
      invoice_number: v5Inv.invoice_number || v5Inv.id,
      date_iso: v5Inv.invoice_date || v5Inv.issued_at || "",
      client_id: quote?.client_id || null,
      po_reference: po?.po_reference || "",
      quote,
      raw_invoice: v5Inv,
      lines
    });
  }
  return out;
}

function activeBatchLockForInvoice(db, invoiceId) {
  const batchesById = new Map((db.pastel_export_batches || []).map((b) => [b.id, b]));
  for (const line of db.pastel_export_lines || []) {
    if (line.invoice_id !== invoiceId) continue;
    const batch = batchesById.get(line.batch_id);
    if (!batch) continue;
    if (batch.status !== "failed" && batch.status !== "cancelled") {
      return { batch, line };
    }
  }
  return null;
}

function resolveDetailCode(line, mapping, glKey) {
  const itemCode = cleanText(line.pastel_item_code);
  const account = cleanText(mapping.gl_accounts?.[glKey]);
  const code = itemCode || account.replace(/^(\d{4})\/(\d{3})$/, "$1$2");
  const store = itemCode ? cleanText(line.pastel_store_code) : "";
  if (!code) {
    throw fail(409, "PASTEL_GL_CODE_MISSING", `Ask Admin to map the ${glKey} account for this Sage company.`);
  }
  if (!/^[A-Z0-9_/-]{1,15}$/i.test(code) || (itemCode && !/^[A-Z0-9]{1,3}$/i.test(store))) {
    throw fail(409, "PASTEL_LINE_MAPPING_INVALID", "Check the Pastel line code and its inventory store.");
  }
  return { code, line_type: itemCode ? "4" : "6", store };
}

function invoiceCurrency(unified) {
  return cleanText(unified.raw_invoice.currency || unified.quote?.currency).toUpperCase();
}

function validateInvoiceDestination(unified, code, mapping, mode) {
  if (code && !/^[A-Z0-9_-]{1,6}$/.test(code)) {
    throw fail(409, "PASTEL_CUSTOMER_CODE_INVALID", "The Pastel customer code must contain at most six characters.");
  }

  const currency = invoiceCurrency(unified);
  if (!/^[A-Z]{3}$/.test(mapping.home_currency)) {
    throw fail(409, "PASTEL_HOME_CURRENCY_MISSING", "Set the target Sage Pastel company's home currency before export.");
  }
  if (!currency && mode === "test_company_rehearsal" && unified.invoice_source === "legacy") return;
  if (!currency) {
    throw fail(409, "PASTEL_INVOICE_CURRENCY_MISSING", "Verify the source invoice currency before export.");
  }
  if (currency !== mapping.home_currency) {
    throw fail(409, "PASTEL_CURRENCY_MISMATCH", "The invoice currency must match the target Pastel company's home currency.");
  }
}

function buildNormalizedInvoiceLines(unified, db, mapping) {
  const quote = unified.quote;
  const taxStatus = cleanText(unified.raw_invoice.tax_status || quote?.tax_status || "unconfigured");
  const taxCode = cleanText(mapping.tax_codes?.[taxStatus]);
  if (!taxCode) {
    throw fail(409, "PASTEL_TAX_MAPPING_MISSING", `Configure a Sage tax code for ORAC tax status '${taxStatus}' before export.`);
  }
  const taxRate = mapping.tax_rates?.[taxCode];
  if (!/^(0[0-9]|[12][0-9]|30)$/.test(taxCode) ||
      !Number.isFinite(taxRate) || taxRate < 0 || taxRate > 1 ||
      ((taxCode === "00" || ["unconfigured", "zero-rated", "exempt"].includes(taxStatus)) && taxRate !== 0)) {
    throw fail(409, "PASTEL_TAX_MAPPING_MISSING", "Configure the Pastel tax code and matching rate before export.");
  }

  if (unified.invoice_source === "v5") {
    const invExclCents = Number(unified.raw_invoice.pre_tax_total_cents || 0);
    const invTaxCents = Number(unified.raw_invoice.tax_total_cents || 0);
    const invInclCents = Number(unified.raw_invoice.grand_total_cents || invExclCents + invTaxCents);

    const detailLines = unified.lines.map((line) => {
      const oracGlKey = line.pricing_basis === "material" ? "SALES-MATERIALS" : "SALES-SERVICE";
      const destination = resolveDetailCode(line, mapping, oracGlKey);
      const exclCents = Number(line.pre_tax_total_cents || 0);
      const lineTaxCents = Math.round(exclCents * taxRate);
      const unitExclCents = Number(line.unit_price_cents || 0);
      const unitInclCents = Math.round(unitExclCents * (1 + taxRate));
      return {
        source_line_id: line.id,
        orac_gl_key: oracGlKey,
        ...destination,
        cost_center: mapping.default_cost_center,
        tax_code: taxCode,
        unit: line.pricing_basis === "material" ? "EACH" : "HRS",
        quantity: Number(line.quantity ?? 1),
        unit_excl_cents: unitExclCents,
        unit_incl_cents: unitInclCents,
        exclusive_cents: exclCents,
        tax_cents: lineTaxCents,
        inclusive_cents: exclCents + lineTaxCents,
        description: cleanText(line.description || "Field service").slice(0, 40)
      };
    });

    const sumExcl = detailLines.reduce((s, l) => s + l.exclusive_cents, 0);
    const sumTax = detailLines.reduce((s, l) => s + l.tax_cents, 0);
    if (sumExcl !== invExclCents || sumTax !== invTaxCents || sumExcl + sumTax !== invInclCents) {
      throw fail(
        409,
        "PASTEL_ROUNDING_TIE_OUT_FAILED",
        `V5 invoice ${unified.invoice_number} lines (${sumExcl}+${sumTax}) do not tie out to header totals (${invExclCents}+${invTaxCents}).`
      );
    }
    return {
      tax_code: taxCode,
      exclusive_cents: invExclCents,
      tax_cents: invTaxCents,
      inclusive_cents: invInclCents,
      details: detailLines
    };
  }

  // Legacy invoice path
  const rawTotalCents = toCents(unified.raw_invoice.total_amount ?? 0, `Invoice ${unified.invoice_number} total`);
  const storedTaxCents = Number.isInteger(unified.raw_invoice.tax_total_cents)
    ? unified.raw_invoice.tax_total_cents
    : 0;
  const rawExclCents = Number.isInteger(unified.raw_invoice.pre_tax_total_cents)
    ? unified.raw_invoice.pre_tax_total_cents
    : rawTotalCents - storedTaxCents;

  const legacyTaxCode = taxCode;
  const sourceLines = unified.lines.length > 0
    ? unified.lines
    : [{
      id: `${unified.invoice_id}_summary`,
      description: "Field service invoice",
      quantity: Math.max(1, countedTimesheets(db, unified.raw_invoice.dispatch_card_id).reduce((s, t) => s + Number(t.hours_logged || 0), 0) || 1),
      unit_price: fromCents(rawExclCents),
      line_total: fromCents(rawExclCents),
      gl_account_code: "SALES-SERVICE",
      cost_center: mapping.default_cost_center
    }];

  const detailLines = sourceLines.map((line) => {
    const oracGlKey = cleanText(line.gl_account_code || "SALES-SERVICE");
    const destination = resolveDetailCode(line, mapping, oracGlKey);
    const lineExclCents = toCents(line.line_total ?? line.amount ?? 0, `Line ${line.id}`);
    const qty = Number(line.quantity ?? 1);
    const unitExclCents = qty > 0 ? Math.round(lineExclCents / qty) : lineExclCents;
    const lineTaxCents = Math.round(lineExclCents * taxRate);
    const unitInclCents = Math.round(unitExclCents * (1 + taxRate));
    return {
      source_line_id: line.id,
      orac_gl_key: oracGlKey,
      ...destination,
      cost_center: cleanText(line.cost_center || mapping.default_cost_center),
      tax_code: legacyTaxCode,
      unit: oracGlKey === "SALES-MATERIALS" ? "EACH" : "HRS",
      quantity: qty,
      unit_excl_cents: unitExclCents,
      unit_incl_cents: unitInclCents,
      exclusive_cents: lineExclCents,
      tax_cents: lineTaxCents,
      inclusive_cents: lineExclCents + lineTaxCents,
      description: cleanText(line.description || "Field service").slice(0, 40)
    };
  });

  const sumExcl = detailLines.reduce((s, l) => s + l.exclusive_cents, 0);
  const sumTax = detailLines.reduce((s, l) => s + l.tax_cents, 0);
  if (sumExcl !== rawExclCents || sumTax !== storedTaxCents || sumExcl + sumTax !== rawTotalCents) {
    throw fail(
      409,
      "PASTEL_ROUNDING_TIE_OUT_FAILED",
      `Invoice ${unified.invoice_number} lines (${sumExcl}+${sumTax}) do not tie out to header total (${rawTotalCents}).`
    );
  }

  return {
    tax_code: legacyTaxCode,
    exclusive_cents: rawExclCents,
    tax_cents: sumTax,
    inclusive_cents: rawTotalCents,
    details: detailLines
  };
}

function prepareInvoice(unified, db, mapping, code, mode) {
  validateInvoiceDestination(unified, code, mapping, mode);
  const built = buildNormalizedInvoiceLines(unified, db, mapping);
  if (!built.details.length || built.inclusive_cents <= 0) {
    throw fail(409, "PASTEL_EMPTY_INVOICE", "Check the invoice lines and total before exporting.");
  }
  for (const line of built.details) {
    if (!Number.isFinite(line.quantity) || line.quantity <= 0 ||
        (line.line_type === "4" && (Number(line.quantity.toFixed(4)) !== line.quantity ||
          Math.round(line.quantity * line.unit_excl_cents) !== line.exclusive_cents))) {
      throw fail(409, "PASTEL_LINE_PRICE_MISMATCH", "Check the invoice line quantity and unit price against the line total.");
    }
  }
  return built;
}

function sourceTotals(inv) {
  const raw = inv.raw_invoice;
  const gross = raw.grand_total_cents ?? (raw.total_amount == null ? null : Math.round(Number(raw.total_amount) * 100));
  const tax = raw.tax_total_cents ?? (inv.invoice_source === "legacy" ? 0 : null);
  const net = raw.pre_tax_total_cents ?? (gross != null && tax != null ? gross - tax : null);
  return [net, tax, gross].map(value => Number.isSafeInteger(value) ? value : null);
}

function hasVerifiedRehearsal(db) {
  return (db.pastel_export_batches || []).some(batch =>
    batch.mode === "test_company_rehearsal" && batch.status === "reconciled" &&
    batch.format_version === SAGE_PARTNER_FORMAT_VERSION && batch.rehearsal_passed === true &&
    Boolean(batch.pastel_document_number));
}

function validateBatchTarget(db, mode, payload) {
  if (mode === "production_staged" && !hasVerifiedRehearsal(db)) {
    throw fail(
      409,
      "PASTEL_REHEARSAL_RECONCILIATION_REQUIRED",
      "Finance must export and reconcile at least one fictional batch in a Pastel test company (including Pastel document number tie-out) before staging live batches."
    );
  }

  const periodOverride = payload?.period == null ? null : Number(payload.period);
  if (periodOverride === null) {
    throw fail(400, "PASTEL_PERIOD_REQUIRED", "Select the Sage accounting period for this batch.");
  }
  if (!/^(?:[1-9]|1[0-3])$/.test(String(payload.period)) || !["number", "string"].includes(typeof payload.period)) {
    throw fail(400, "PASTEL_PERIOD_INVALID", "Sage accounting period must be an integer between 1 and 13.");
  }

  return periodOverride;
}

function resolveBatchInvoice(db, byId, invId, mapping, mode, periodOverride, payload) {
  const unified = byId.get(invId);
  if (!unified) {
    throw fail(404, "INVOICE_NOT_ELIGIBLE_OR_NOT_FOUND", `Issued invoice '${invId}' not found or voided/draft.`);
  }
  const existingLock = activeBatchLockForInvoice(db, invId);
  if (existingLock) {
    throw fail(
      409,
      "PASTEL_DUPLICATE_INVOICE_BLOCKED",
      `Invoice ${unified.invoice_number} is already locked in batch ${existingLock.batch.orac_reference} (status: ${existingLock.batch.status}). Duplicate export is blocked.`,
      {
        invoice_id: invId,
        existing_batch_id: existingLock.batch.id,
        existing_orac_reference: existingLock.batch.orac_reference,
        existing_pastel_document_number: existingLock.batch.pastel_document_number || null
      }
    );
  }
  const { client, code } = resolveClientCustomerCode(db, unified.client_id, mapping, mode);
  if (!code) {
    throw fail(
      409,
      "PASTEL_CUSTOMER_CODE_MISSING",
      `Client '${client?.name || unified.client_id || "Unknown"}' lacks an approved Pastel customer account code.`,
      { client_id: unified.client_id, invoice_id: invId }
    );
  }
  const sageDate = sageDateDDMMYYYY(unified.date_iso);
  const period = periodOverride;
  if (!sageDate || !period) {
    throw fail(409, "PASTEL_DATE_INVALID", `Invoice ${unified.invoice_number} has an invalid date for Pastel batch export.`);
  }
  const built = prepareInvoice(unified, db, mapping, code, mode);
  if (!invoiceCurrency(unified) && payload.rehearsal_currency !== mapping.home_currency) {
    throw fail(409, "PASTEL_REHEARSAL_CURRENCY_REQUIRED", "Confirm the test currency for the selected legacy invoices without a recorded currency.");
  }
  const schedule = paymentSchedule(unified, mapping);
  return { unified, customer_account_code: code, client_name: client?.name || "", sage_date: sageDate, schedule, period, built };
}

const CHECK_FIELDS = {
  PASTEL_CUSTOMER_CODE_MISSING: ["client.pastel_account_code", "Enter the approved customer code for this company."],
  PASTEL_CUSTOMER_CODE_INVALID: ["client.pastel_account_code", "Check the customer code against this company."],
  PASTEL_CURRENCY_MISMATCH: ["invoice.currency", "Check the invoice currency and company. No conversion is performed."],
  PASTEL_INVOICE_CURRENCY_MISSING: ["invoice.currency", "Verify the original invoice currency."],
  PASTEL_REHEARSAL_CURRENCY_REQUIRED: ["invoice.currency", "Confirm the currency for the rehearsal only."],
  PASTEL_HOME_CURRENCY_MISSING: ["pastel_mapping.home_currency", "Ask Admin to confirm the company currency."],
  PASTEL_DATE_INVALID: ["invoice.generated_at", "Check the issue date on the original invoice."],
  PASTEL_PAYMENT_TERMS_REQUIRED: ["client.payment_terms", "Ask Admin to set terms for this customer and target."],
  PASTEL_DUE_DATE_INVALID: ["invoice.due_date", "Correct the due date on the source invoice."],
  PASTEL_PERIOD_REQUIRED: ["batch.period", "Select the matching Sage period."],
  PASTEL_PERIOD_INVALID: ["batch.period", "Enter a whole number from 1 to 13."],
  PASTEL_REHEARSAL_RECONCILIATION_REQUIRED: ["batch.mode", "Complete a verified test company rehearsal first."],
  PASTEL_TAX_MAPPING_MISSING: ["line.tax_status", "Ask Admin to confirm the Sage tax code and rate."],
  PASTEL_GL_CODE_MISSING: ["line.gl_account_code", "Ask Admin to confirm the sales account."],
  PASTEL_LINE_MAPPING_INVALID: ["line.gl_account_code", "Check the item, store and account."],
  PASTEL_LINE_PRICE_MISMATCH: ["line.unit_price", "Check the price, line amount and quantity."],
  PASTEL_EMPTY_INVOICE: ["invoice.lines", "Verify the invoice lines."],
  PASTEL_DUPLICATE_INVOICE_BLOCKED: ["invoice_id", "Review the existing batch before retrying."],
  INVOICE_NOT_ELIGIBLE_OR_NOT_FOUND: ["invoice_id", "Refresh the list and select an issued invoice."]
};

// Use the same checks as batch creation, before assigning numbers or writing records.
export function previewPastelImportBatch(db, payload) {
  const mode = parseBatchMode(payload?.mode);
  const ids = payload?.invoice_ids;
  if (!Array.isArray(ids) || !ids.length) {
    throw fail(400, "PASTEL_INVOICE_IDS_REQUIRED", "Select issued invoices to check.");
  }
  const mapping = getPastelMappingConfig(db, mode);
  const byId = new Map(collectUnifiedIssuedInvoices(db).map(item => [item.invoice_id, item]));
  const seen = new Set();
  const rows = ids.map((id, index) => {
    const key = typeof id === "string" ? id.trim() : "";
    const ref = { row_number: index + 1, invoice_reference: byId.get(key)?.invoice_number || key };
    try {
      if (!key) throw fail(400, "INVOICE_NOT_ELIGIBLE_OR_NOT_FOUND", "Missing invoice reference.");
      if (seen.has(key)) return { ...ref, valid: false, code: "PASTEL_DUPLICATE_INVOICE_BLOCKED",
        field: "invoice_id", issue: "Invoice appears more than once.", next_action: "Remove the repeated row." };
      seen.add(key);
      const period = validateBatchTarget(db, mode, payload);
      const { schedule, built } = resolveBatchInvoice(db, byId, key, mapping, mode, period, payload);
      return { ...ref, valid: true, field: null, issue: null, code: null, next_action: null,
        due_date: schedule.sage_due_date, inclusive_cents: built.inclusive_cents };
    } catch (error) {
      if (!error.status || !error.code) throw error;
      const [field, next_action] = CHECK_FIELDS[error.code] || ["invoice.lines", "Check the source, then run the check again."];
      return { ...ref, valid: false, field, issue: error.message, code: error.code, next_action };
    }
  });
  const valid_count = rows.filter(row => row.valid).length;
  return { mode, currency: mapping.home_currency, valid_count, rejected_count: rows.length - valid_count, rows };
}

export function listPastelBatchesOverview(db, requestedMode) {
  const mode = parseBatchMode(requestedMode);
  const mapping = getPastelMappingConfig(db, mode);
  const allIssued = collectUnifiedIssuedInvoices(db);

  const readiness = allIssued.map((inv) => {
    const lock = activeBatchLockForInvoice(db, inv.invoice_id);
    const { client, code } = resolveClientCustomerCode(db, inv.client_id, mapping, mode);
    const sageDate = sageDateDDMMYYYY(inv.date_iso);
    const blockers = [];
    if (lock) {
      blockers.push({
        code: "PASTEL_DUPLICATE_INVOICE_BLOCKED",
        message: `Already included in batch ${lock.batch.orac_reference} (${lock.batch.status}).`,
        batch_id: lock.batch.id,
        orac_reference: lock.batch.orac_reference,
        pastel_document_number: lock.batch.pastel_document_number || null
      });
    }
    if (!code) {
      blockers.push({
        code: "PASTEL_CUSTOMER_CODE_MISSING",
        message: `Client '${client?.name || inv.client_id || "Unknown"}' has no approved Pastel customer code.`
      });
    }
    if (!sageDate) {
      blockers.push({
        code: "PASTEL_DATE_INVALID",
        message: `Invoice ${inv.invoice_number} has an invalid or missing date.`
      });
    }

    let schedule = {};
    if (sageDate) {
      try {
        schedule = paymentSchedule(inv, mapping);
      } catch (err) {
        blockers.push({ code: err.code || "PASTEL_DUE_DATE_INVALID", message: err.message });
      }
    }
    let [exclusiveCents, taxCents, inclusiveCents] = sourceTotals(inv);
    try {
      const built = prepareInvoice(inv, db, mapping, code, mode);
      exclusiveCents = built.exclusive_cents;
      taxCents = built.tax_cents;
      inclusiveCents = built.inclusive_cents;
    } catch (err) {
      blockers.push({ code: err.code || "PASTEL_VALIDATION_ERROR", message: err.message });
    }

    return {
      invoice_id: inv.invoice_id,
      invoice_number: inv.invoice_number,
      invoice_source: inv.invoice_source,
      client_id: inv.client_id,
      client_name: client?.name || "Unknown client",
      currency: invoiceCurrency(inv),
      requires_rehearsal_currency: mode === "test_company_rehearsal" && inv.invoice_source === "legacy" && !invoiceCurrency(inv),
      customer_account_code: code || null,
      po_reference: inv.po_reference,
      sage_date: sageDate || null,
      ...schedule,
      exclusive_cents: exclusiveCents,
      tax_cents: taxCents,
      inclusive_cents: inclusiveCents,
      exclusive_amount: exclusiveCents == null ? null : fromCents(exclusiveCents),
      tax_amount: taxCents == null ? null : fromCents(taxCents),
      inclusive_amount: inclusiveCents == null ? null : fromCents(inclusiveCents),
      already_batched: Boolean(lock),
      existing_batch_reference: lock?.batch?.orac_reference || null,
      existing_pastel_document_number: lock?.batch?.pastel_document_number || null,
      eligible_for_batch: blockers.length === 0,
      blockers
    };
  });

  const batches = (db.pastel_export_batches || [])
    .filter((batch) => batch.mode === mode)
    .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))
    .map(({ positional_csv, ...summary }) => ({
      ...summary,
      lines: (db.pastel_export_lines || []).filter((l) => l.batch_id === summary.id)
    }));

  return {
    mode,
    rehearsal_reconciled: hasVerifiedRehearsal(db),
    live_posting_eligible: false,
    reconciliation_report: buildPastelReconciliationReport(db, mode),
    mapping,
    eligible_invoices: readiness,
    batches
  };
}

export function createPastelExportBatch(db, store, actor, payload) {
  const mode = parseBatchMode(payload?.mode);

  const periodOverride = validateBatchTarget(db, mode, payload);
  const requestedIds = Array.isArray(payload?.invoice_ids)
    ? payload.invoice_ids.map(id => typeof id === "string" ? id.trim() : "") : [];
  if (requestedIds.some(id => !id)) throw fail(400, "INVOICE_NOT_ELIGIBLE_OR_NOT_FOUND", "Missing invoice reference.");
  if (new Set(requestedIds).size !== requestedIds.length) {
    throw fail(409, "PASTEL_DUPLICATE_INVOICE_BLOCKED", "Remove the repeated invoice and retry.");
  }
  if (requestedIds.length === 0) {
    throw fail(400, "PASTEL_INVOICE_IDS_REQUIRED", "Select at least one issued invoice to include in the Pastel batch.");
  }

  // A retry can only recover the same export, including document order.
  // Older batches without a request fingerprint cannot establish that match.
  const idempotencyKey = cleanText(payload.idempotency_key) || null;
  const requestHash = idempotencyKey ? hashCsv(JSON.stringify({
    version: SAGE_PARTNER_FORMAT_VERSION, actor: actor.id, mode, period: periodOverride,
    invoices: requestedIds, currency: payload.rehearsal_currency ?? null, notes: cleanText(payload.notes)
  })) : null;
  if (idempotencyKey) {
    const prior = (db.pastel_export_batches || []).find(b => b.idempotency_key === idempotencyKey);
    if (prior) {
      if (prior.request_hash !== requestHash || prior.format_version !== SAGE_PARTNER_FORMAT_VERSION) {
        throw fail(409, "PASTEL_IDEMPOTENCY_CONFLICT",
          "This retry key belongs to a different export. Check the existing batch before requesting another file.");
      }
      return { idempotent_replay: true, batch: JSON.parse(JSON.stringify(prior)) };
    }
  }

  const mapping = getPastelMappingConfig(db, mode);
  const allIssued = collectUnifiedIssuedInvoices(db);
  const byId = new Map(allIssued.map((item) => [item.invoice_id, item]));

  const resolvedInvoices = requestedIds.map(invId =>
    resolveBatchInvoice(db, byId, invId, mapping, mode, periodOverride, payload));

  const nextSeq = (db.pastel_export_batches || []).length + 1;
  const year = new Intl.DateTimeFormat("en", { timeZone: "Africa/Harare", year: "numeric" }).format(new Date());
  const oracReference = `ORAC-PB-${year}-${String(nextSeq).padStart(4, "0")}`;
  const batchId = store.id("pbat");
  const now = new Date().toISOString();

  const positionalRows = [];
  const lineRecords = [];
  let exclusiveTotalCents = 0;
  let taxTotalCents = 0;
  let inclusiveTotalCents = 0;
  let detailCount = 0;

  for (const item of resolvedInvoices) {
    const invoiceNumber = item.unified.invoice_number;
    positionalRows.push([
      "Header",
      invoiceNumber.slice(0, 8),
      " ",
      " ",
      item.customer_account_code,
      item.period,
      item.sage_date,
      item.unified.po_reference.slice(0, 25),
      "N",
      0,
      ("ORAC Ref:" + oracReference).slice(0, 30),
      ("ORAC Inv:" + invoiceNumber).slice(0, 30),
      "",
      "", "", "", "", "",
      "",
      0,
      item.schedule.sage_due_date, "", "", "",
      "1.000000",
      "", "", "", " "
    ]);

    exclusiveTotalCents += item.built.exclusive_cents;
    taxTotalCents += item.built.tax_cents;
    inclusiveTotalCents += item.built.inclusive_cents;

    for (const det of item.built.details) {
      // Partner disables quantity on GL lines. Send one full amount, never an hourly rate.
      const gl = det.line_type === "6";
      detailCount += 1;
      positionalRows.push([
        "Detail",
        "0.00",
        gl ? "1.0000" : det.quantity.toFixed(4),
        fromCents(gl ? det.exclusive_cents : det.unit_excl_cents).toFixed(2),
        fromCents(gl ? det.inclusive_cents : det.unit_incl_cents).toFixed(2),
        gl ? "" : det.unit,
        det.tax_code,
        "0",
        "0",
        det.code,
        det.description,
        det.line_type,
        "",
        det.store
      ]);
    }

    lineRecords.push({
      id: store.id("pbl"),
      batch_id: batchId,
      orac_reference: oracReference,
      invoice_id: item.unified.invoice_id,
      invoice_number: item.unified.invoice_number,
      invoice_source: item.unified.invoice_source,
      source_currency: invoiceCurrency(item.unified) || null,
      rehearsal_currency: invoiceCurrency(item.unified) ? null : mapping.home_currency,
      client_id: item.unified.client_id,
      client_name: item.client_name,
      customer_account_code: item.customer_account_code,
      sage_date: item.sage_date,
      ...item.schedule,
      period: item.period,
      po_reference: item.unified.po_reference,
      tax_code: item.built.tax_code,
      detail_count: item.built.details.length,
      exclusive_cents: item.built.exclusive_cents,
      tax_cents: item.built.tax_cents,
      inclusive_cents: item.built.inclusive_cents,
      pastel_document_number: null,
      status: "exported_awaiting_reconciliation"
    });
  }

  const positionalCsv = positionalRows.map((row) => row.map(csvEscape).join(",")).join("\r\n") + "\r\n";
  const sha256 = hashCsv(positionalCsv);

  const batch = {
    id: batchId,
    orac_reference: oracReference,
    format_version: SAGE_PARTNER_FORMAT_VERSION,
    currency: mapping.home_currency,
    mode,
    environment_designation: mode === "test_company_rehearsal"
      ? "PASTEL_TEST_COMPANY_REHEARSAL"
      : "STAGED_PRODUCTION_AWAITING_RECONCILIATION",
    status: "exported_awaiting_reconciliation",
    posted: false,
    accounting_posted: false,
    pastel_document_number: null,
    reconciled_by: null,
    reconciled_at: null,
    reconciliation_notes: "",
    failure_reason: null,
    idempotency_key: idempotencyKey,
    ...(requestHash ? { request_hash: requestHash } : {}),
    invoice_ids: resolvedInvoices.map((r) => r.unified.invoice_id),
    control_totals: {
      invoice_count: resolvedInvoices.length,
      header_count: resolvedInvoices.length,
      detail_count: detailCount,
      exclusive_total_cents: exclusiveTotalCents,
      tax_total_cents: taxTotalCents,
      inclusive_total_cents: inclusiveTotalCents,
      exclusive_total: fromCents(exclusiveTotalCents),
      tax_total: fromCents(taxTotalCents),
      inclusive_total: fromCents(inclusiveTotalCents)
    },
    positional_csv: positionalCsv,
    sha256,
    notes: cleanText(payload?.notes),
    created_by: actor.id,
    created_at: now
  };

  (db.pastel_export_batches ||= []).push(batch);
  (db.pastel_export_lines ||= []).push(...lineRecords);
  store.audit(db, actor, "pastel_export_batch", batch.id, "PASTEL_POSITIONAL_BATCH_EXPORTED", null, {
    id: batch.id,
    orac_reference: batch.orac_reference,
    mode: batch.mode,
    status: batch.status,
    posted: false,
    accounting_posted: false,
    control_totals: batch.control_totals,
    sha256: batch.sha256
  });

  return { idempotent_replay: false, batch: JSON.parse(JSON.stringify(batch)), lines: lineRecords };
}

export function reconcilePastelExportBatch(db, store, actor, batchId, payload) {
  const batch = (db.pastel_export_batches || []).find((b) => b.id === batchId);
  if (!batch) throw fail(404, "PASTEL_BATCH_NOT_FOUND", "Pastel export batch not found.");
  if (batch.status !== "exported_awaiting_reconciliation") {
    throw fail(409, "PASTEL_BATCH_NOT_RECONCILABLE", `Batch ${batch.orac_reference} is already '${batch.status}'.`);
  }

  const outcome = cleanText(payload?.outcome);
  if (!["reconciled", "failed"].includes(outcome)) {
    throw fail(400, "PASTEL_RECONCILE_OUTCOME_INVALID", "outcome must be 'reconciled' or 'failed'.");
  }

  const before = JSON.parse(JSON.stringify({ ...batch, positional_csv: "[omitted]" }));
  const now = new Date().toISOString();
  const batchLines = (db.pastel_export_lines || []).filter((l) => l.batch_id === batch.id);

  if (outcome === "failed") {
    const reason = cleanText(payload?.failure_reason || payload?.notes);
    if (!reason) throw fail(400, "PASTEL_FAILURE_REASON_REQUIRED", "failure_reason is required when recording a failed Pastel import.");
    batch.status = "failed";
    batch.posted = false;
    batch.accounting_posted = false;
    batch.pastel_document_number = null;
    batch.failure_reason = reason;
    batch.reconciled_by = actor.id;
    batch.reconciled_at = now;
    for (const line of batchLines) {
      line.status = "failed_unposted";
      line.pastel_document_number = null;
    }
    store.audit(db, actor, "pastel_export_batch", batch.id, "PASTEL_BATCH_IMPORT_FAILED", before, {
      id: batch.id, orac_reference: batch.orac_reference, status: batch.status, posted: false, failure_reason: reason
    });
    return JSON.parse(JSON.stringify(batch));
  }

  // Reconciled outcome: require Pastel document number and exact cent tie-out.
  if (!batchLines.length || batchLines.length !== batch.control_totals.invoice_count) {
    throw fail(409, "PASTEL_BATCH_INCOMPLETE", "The invoice list does not match the exported batch.");
  }
  const documents = batchLines.map(line => cleanText(batchLines.length === 1
    ? payload?.pastel_document_number
    : payload?.line_document_numbers?.[line.invoice_id]).toUpperCase());
  if (documents.some(number => !number || number.length > 8)) {
    throw fail(400, "PASTEL_DOCUMENT_NUMBER_REQUIRED", "Enter each assigned Pastel document number (up to eight characters).");
  }
  const pastelDocNum = documents[0];
  const prior = (db.pastel_export_batches || []).filter(other => other.status === "reconciled" && other.mode === batch.mode);
  const priorIds = new Set(prior.map(other => other.id));
  const used = new Set(prior.map(other => cleanText(other.pastel_document_number).toUpperCase()));
  for (const line of db.pastel_export_lines || []) {
    if (priorIds.has(line.batch_id)) used.add(cleanText(line.pastel_document_number).toUpperCase());
  }
  if (new Set(documents).size !== documents.length || documents.some(number => used.has(number))) {
    throw fail(409, "PASTEL_DOCUMENT_NUMBER_DUPLICATE", "Each invoice needs a unique Pastel document number for this target.");
  }

  let confirmedExclCents;
  let confirmedTaxCents;
  let confirmedInclCents;
  try {
    for (const key of ["confirmed_exclusive_total", "confirmed_tax_total", "confirmed_inclusive_total"]) {
      if (Number.isSafeInteger(payload?.[key + "_cents"])) continue;
      const value = payload?.[key];
      if (!["string", "number"].includes(typeof value) || !String(value).trim()) {
        throw new Error("Enter all three Pastel totals, including zero tax when applicable.");
      }
    }
    confirmedExclCents = Number.isInteger(payload?.confirmed_exclusive_total_cents)
      ? payload.confirmed_exclusive_total_cents
      : toCents(payload?.confirmed_exclusive_total, "confirmed_exclusive_total");
    confirmedTaxCents = Number.isInteger(payload?.confirmed_tax_total_cents)
      ? payload.confirmed_tax_total_cents
      : toCents(payload?.confirmed_tax_total, "confirmed_tax_total");
    confirmedInclCents = Number.isInteger(payload?.confirmed_inclusive_total_cents)
      ? payload.confirmed_inclusive_total_cents
      : toCents(payload?.confirmed_inclusive_total, "confirmed_inclusive_total");
  } catch (err) {
    throw fail(400, "PASTEL_CONTROL_TOTAL_INVALID", err.message);
  }

  if (
    confirmedExclCents !== batch.control_totals.exclusive_total_cents ||
    confirmedTaxCents !== batch.control_totals.tax_total_cents ||
    confirmedInclCents !== batch.control_totals.inclusive_total_cents
  ) {
    throw fail(
      409,
      "PASTEL_CONTROL_TOTAL_MISMATCH",
      `Pastel confirmed totals (${fromCents(confirmedExclCents)} + ${fromCents(confirmedTaxCents)} = ${fromCents(confirmedInclCents)}) do not match ORAC batch control totals (${batch.control_totals.exclusive_total} + ${batch.control_totals.tax_total} = ${batch.control_totals.inclusive_total}).`
    );
  }

  if (payload?.codes_verified !== true) {
    throw fail(400, "PASTEL_CODES_UNVERIFIED", "Confirm the customer, period, currency and line codes against Sage.");
  }
  const confirmedLines = batchLines.map(line => {
    if (batchLines.length === 1) return confirmedInclCents;
    const raw = payload.line_inclusive_totals?.[line.invoice_id];
    if (!["number", "string"].includes(typeof raw) || !/^\d+(?:\.\d{1,2})?$/.test(String(raw).trim())) {
      throw fail(400, "PASTEL_LINE_TOTAL_REQUIRED", "Enter the Sage inclusive amount for " + line.invoice_number + ".");
    }
    const cents = toCents(raw);
    if (!Number.isSafeInteger(cents) || cents !== line.inclusive_cents) {
      throw fail(409, "PASTEL_LINE_TOTAL_MISMATCH", "Check the Sage inclusive amount for " + line.invoice_number + ".");
    }
    return cents;
  });
  if (confirmedLines.some((cents, index) => cents !== batchLines[index].inclusive_cents) ||
      confirmedLines.reduce((sum, cents) => sum + cents, 0) !== confirmedInclCents) {
    throw fail(409, "PASTEL_BATCH_INCOMPLETE", "Invoice amounts do not match the exported batch.");
  }
  batch.status = "reconciled";
  batch.pastel_document_number = pastelDocNum;
  batch.reconciled_by = actor.id;
  batch.reconciled_at = now;
  batch.reconciliation_notes = cleanText(payload?.notes);
  batch.codes_verified = payload?.codes_verified === true;
  batch.tax_verified = true;
  batch.rounding_verified = true;
  // A match confirms the import totals only. No journal update runs here.
  batch.posted = false;
  batch.accounting_posted = false;
  batch.rehearsal_passed = batch.mode === "test_company_rehearsal" &&
    batch.format_version === SAGE_PARTNER_FORMAT_VERSION && batchLines.every(line => Boolean(line.source_currency));

  for (const [index, line] of batchLines.entries()) {
    line.status = "reconciled";
    line.pastel_document_number = documents[index];
    line.confirmed_inclusive_cents = confirmedLines[index];
  }

  store.audit(db, actor, "pastel_export_batch", batch.id, "PASTEL_BATCH_RECONCILED", before, {
    id: batch.id,
    orac_reference: batch.orac_reference,
    pastel_document_number: batch.pastel_document_number,
    status: batch.status,
    posted: batch.posted,
    accounting_posted: batch.accounting_posted,
    control_totals: batch.control_totals
  });

  return JSON.parse(JSON.stringify(batch));
}

// D15. Pastel export batch and reconciliation report.
// Read-only: assembles existing pastel_export_batches/pastel_export_lines fields into the
// row shape Finance needs — ORAC invoice number, Pastel document number, batch reference,
// currency, subtotal/tax/total, variance and reconciliation status — without computing or
// changing posting status. Flags unmatched (still awaiting reconciliation or failed) and
// any ORAC invoice appearing in more than one non-cancelled batch line as a duplicate.
export function buildPastelReconciliationReport(db, requestedMode) {
  const mode = requestedMode == null ? null : parseBatchMode(requestedMode);
  const batchesById = new Map((db.pastel_export_batches || []).map((b) => [b.id, b]));
  const lines = (db.pastel_export_lines || []).filter(line => !mode || batchesById.get(line.batch_id)?.mode === mode);

  const seenInvoiceIds = new Map();
  for (const line of lines) {
    const batch = batchesById.get(line.batch_id);
    if (!batch || batch.status === "failed") continue;
    seenInvoiceIds.set(line.invoice_id, (seenInvoiceIds.get(line.invoice_id) || 0) + 1);
  }

  const rows = lines.map((line) => {
    const batch = batchesById.get(line.batch_id);
    const reconciled = batch?.status === "reconciled" && Boolean(line.pastel_document_number);
    const confirmed = reconciled && Number.isSafeInteger(line.confirmed_inclusive_cents);
    const difference = confirmed && Number.isSafeInteger(line.inclusive_cents)
      ? line.confirmed_inclusive_cents - line.inclusive_cents : null;
    return {
      orac_invoice_number: line.invoice_number,
      pastel_document_number: line.pastel_document_number || null,
      orac_reference: line.orac_reference,
      batch_id: line.batch_id,
      currency: line.source_currency || line.rehearsal_currency || batch?.currency || null,
      subtotal: fromCents(line.exclusive_cents),
      tax: fromCents(line.tax_cents),
      total: fromCents(line.inclusive_cents),
      confirmed_total: confirmed ? fromCents(line.confirmed_inclusive_cents) : null,
      variance: difference === null ? null : fromCents(difference),
      sage_due_date: line.sage_due_date || null,
      rehearsal_currency: Boolean(line.rehearsal_currency),
      reconciliation_status: batch ? batch.status : "unknown_batch",
      is_unmatched: !reconciled || difference !== 0,
      is_duplicate_reference: Boolean(batch && batch.status !== "failed") && (seenInvoiceIds.get(line.invoice_id) || 0) > 1,
      posted_to_ledger: Boolean(batch?.accounting_posted)
    };
  });

  return {
    row_count: rows.length,
    reconciled_count: rows.filter((r) => !r.is_unmatched).length,
    unmatched_count: rows.filter((r) => r.is_unmatched).length,
    duplicate_count: rows.filter((r) => r.is_duplicate_reference).length,
    rows
  };
}
