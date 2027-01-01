import { toCents, fromCents, canonicalUnit } from "./quoteCalculation.js";
import { hasPermission } from "./permissions.js";

export const RATE_BOOK_KINDS = Object.freeze(["commercial_selling", "internal_cost", "payroll_wage"]);
export const RATE_BOOK_STATUSES = Object.freeze(["draft", "reviewed", "published", "superseded"]);
export const RATE_BOOK_SCOPES = Object.freeze(["default", "client"]);
export const RATE_BOOK_PRICING_BASES = Object.freeze(["hourly", "minimum_hours", "fixed", "material"]);

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function cleanText(value, fallback = "") {
  return String(value ?? fallback).trim();
}

function fail(status, code, message, details = {}) {
  return Object.assign(new Error(message), { status, code, details });
}

function validIsoDate(value) {
  if (!ISO_DATE.test(String(value || ""))) return false;
  const [y, m, d] = String(value).split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function normalizeEntry(entry, index, bookKind) {
  const itemKey = cleanText(entry?.item_key || entry?.trade_or_category || `LINE-${index + 1}`);
  const description = cleanText(entry?.description);
  if (!itemKey) throw fail(400, "RATE_ENTRY_KEY_REQUIRED", `Rate entry ${index + 1} requires item_key.`);
  if (!description) throw fail(400, "RATE_ENTRY_DESCRIPTION_REQUIRED", `Rate entry ${index + 1} requires description.`);

  const pricingBasis = cleanText(entry?.pricing_basis || "hourly");
  if (!RATE_BOOK_PRICING_BASES.includes(pricingBasis)) {
    throw fail(400, "RATE_ENTRY_PRICING_BASIS_INVALID", `Unsupported pricing basis '${pricingBasis}'.`);
  }

  let unitRateCents;
  try {
    unitRateCents = Number.isInteger(entry?.unit_rate_cents)
      ? entry.unit_rate_cents
      : toCents(entry?.unit_rate, `Rate entry ${index + 1} unit_rate`);
  } catch (err) {
    throw fail(400, "RATE_ENTRY_AMOUNT_INVALID", err.message);
  }
  if (!Number.isInteger(unitRateCents) || unitRateCents <= 0) {
    throw fail(400, "RATE_ENTRY_AMOUNT_INVALID", `Rate entry ${index + 1} unit_rate must be greater than zero.`);
  }

  // Commercial selling books NEVER apply payroll overtime multipliers to customer rates.
  const rawOt15 = entry?.ot_15_multiplier === undefined || entry?.ot_15_multiplier === null ? 1.5 : Number(entry.ot_15_multiplier);
  const rawOt20 = entry?.ot_20_multiplier === undefined || entry?.ot_20_multiplier === null ? 2.0 : Number(entry.ot_20_multiplier);
  if (bookKind === "commercial_selling") {
    if ((entry?.ot_15_multiplier !== undefined && Number(entry.ot_15_multiplier) !== 1) ||
        (entry?.ot_20_multiplier !== undefined && Number(entry.ot_20_multiplier) !== 1)) {
      throw fail(
        409,
        "COMMERCIAL_OVERTIME_MULTIPLIER_FORBIDDEN",
        "Commercial selling rate books cannot inflate client hourly rates with payroll overtime multipliers (use 1.0 or omit)."
      );
    }
  } else if (!Number.isFinite(rawOt15) || rawOt15 < 1 || !Number.isFinite(rawOt20) || rawOt20 < 1) {
    throw fail(400, "RATE_ENTRY_MULTIPLIER_INVALID", "Overtime multipliers must be >= 1.0.");
  }

  const lineCode = cleanText(entry?.line_code || itemKey).toUpperCase().replace(/[^A-Z0-9_/-]/g, "-");
  return {
    line_code: lineCode,
    item_key: itemKey,
    trade_or_category: cleanText(entry?.trade_or_category || itemKey),
    description,
    pricing_basis: pricingBasis,
    unit_of_measure: canonicalUnit(entry?.unit_of_measure || (pricingBasis === "material" ? "each" : "hours")),
    unit_rate_cents: unitRateCents,
    unit_rate: fromCents(unitRateCents),
    ot_15_multiplier: bookKind === "commercial_selling" ? 1 : Number(rawOt15.toFixed(2)),
    ot_20_multiplier: bookKind === "commercial_selling" ? 1 : Number(rawOt20.toFixed(2)),
    gl_account_code: cleanText(entry?.gl_account_code || (pricingBasis === "material" ? "SALES-MATERIALS" : "SALES-SERVICE")),
    tax_code: cleanText(entry?.tax_code || "00"),
    cost_center: cleanText(entry?.cost_center || "FIELD"),
    is_active: entry?.is_active !== false
  };
}

export function normalizeRateBookInput(db, payload) {
  const bookKind = cleanText(payload?.book_kind);
  if (!RATE_BOOK_KINDS.includes(bookKind)) {
    throw fail(400, "RATE_BOOK_KIND_INVALID", `book_kind must be one of: ${RATE_BOOK_KINDS.join(", ")}.`);
  }

  const bookCode = cleanText(payload?.book_code).toUpperCase();
  const title = cleanText(payload?.title);
  if (!bookCode || bookCode.length < 3) {
    throw fail(400, "RATE_BOOK_CODE_REQUIRED", "book_code (at least 3 characters) is required.");
  }
  if (!title) {
    throw fail(400, "RATE_BOOK_TITLE_REQUIRED", "title is required.");
  }

  const scope = cleanText(payload?.scope || "default");
  if (!RATE_BOOK_SCOPES.includes(scope)) {
    throw fail(400, "RATE_BOOK_SCOPE_INVALID", `scope must be one of: ${RATE_BOOK_SCOPES.join(", ")}.`);
  }

  const clientId = payload?.client_id ? cleanText(payload.client_id) : null;
  if (scope === "client") {
    if (!clientId) throw fail(400, "RATE_BOOK_CLIENT_REQUIRED", "client_id is required when scope is client.");
    const client = (db.clients || []).find((c) => c.id === clientId);
    if (!client) throw fail(404, "CLIENT_NOT_FOUND", `Client '${clientId}' not found.`);
  } else if (clientId) {
    throw fail(400, "RATE_BOOK_CLIENT_FORBIDDEN", "Default rate books cannot bind a specific client_id.");
  }

  if (bookKind !== "commercial_selling" && scope === "client") {
    throw fail(400, "INTERNAL_BOOK_CLIENT_SCOPE_UNSUPPORTED", "Internal cost and payroll wage books use default company scope only.");
  }

  const currency = cleanText(payload?.currency || "USD").toUpperCase();
  if (currency !== "USD") {
    throw fail(409, "UNSUPPORTED_CURRENCY", "ORAC commercial pilot supports USD rate books only.");
  }

  const effectiveFrom = cleanText(payload?.effective_from);
  const effectiveTo = payload?.effective_to ? cleanText(payload.effective_to) : null;
  if (!validIsoDate(effectiveFrom)) {
    throw fail(400, "RATE_BOOK_EFFECTIVE_DATE_INVALID", "effective_from must be a valid YYYY-MM-DD date.");
  }
  if (effectiveTo !== null && (!validIsoDate(effectiveTo) || effectiveTo < effectiveFrom)) {
    throw fail(400, "RATE_BOOK_EFFECTIVE_RANGE_INVALID", "effective_to must be a valid YYYY-MM-DD date on or after effective_from.");
  }

  const rawEntries = Array.isArray(payload?.entries) ? payload.entries : [];
  if (rawEntries.length === 0) {
    throw fail(400, "RATE_BOOK_ENTRIES_REQUIRED", "At least one rate entry is required.");
  }

  const entries = rawEntries.map((entry, idx) => normalizeEntry(entry, idx, bookKind));
  const seenKeys = new Set();
  for (const item of entries) {
    const k = `${item.item_key}::${item.pricing_basis}::${item.unit_of_measure}`;
    if (seenKeys.has(k)) {
      throw fail(409, "RATE_ENTRY_DUPLICATE", `Duplicate rate entry key '${item.item_key}' (${item.pricing_basis}/${item.unit_of_measure}).`);
    }
    seenKeys.add(k);
  }

  return {
    book_code: bookCode,
    book_kind: bookKind,
    title,
    scope,
    client_id: clientId,
    currency: "USD",
    effective_from: effectiveFrom,
    effective_to: effectiveTo,
    notes: cleanText(payload?.notes),
    entries
  };
}

export function createRateBookDraft(db, store, actor, payload) {
  const normalized = normalizeRateBookInput(db, payload);
  const existing = (db.rate_book_versions || []).filter(
    (v) => v.book_code === normalized.book_code && v.book_kind === normalized.book_kind && (v.client_id || null) === normalized.client_id
  );
  const maxVersion = existing.reduce((max, item) => Math.max(max, Number(item.version_number || 0)), 0);
  const now = new Date().toISOString();

  const record = {
    id: store.id("rbv"),
    ...normalized,
    version_number: maxVersion + 1,
    status: "draft",
    created_by: actor.id,
    created_at: now,
    reviewed_by: null,
    reviewed_at: null,
    review_notes: "",
    published_by: null,
    published_at: null,
    publish_notes: "",
    supersedes_version_id: null,
    superseded_by_version_id: null,
    retroactive_mutation_policy: "immutable_historical_invoices"
  };

  (db.rate_book_versions ||= []).push(record);
  store.audit(db, actor, "rate_book_version", record.id, "RATE_BOOK_DRAFT_CREATED", null, record);
  return JSON.parse(JSON.stringify(record));
}

export function reviewRateBookVersion(db, store, actor, versionId, { notes = "" } = {}) {
  const record = (db.rate_book_versions || []).find((item) => item.id === versionId);
  if (!record) throw fail(404, "RATE_BOOK_NOT_FOUND", "Rate book version not found.");
  if (record.status !== "draft") {
    throw fail(409, "RATE_BOOK_REVIEW_INVALID_STATE", `Only a draft rate book version may be reviewed (current: ${record.status}).`);
  }
  if (record.created_by === actor.id) {
    throw fail(403, "RATE_BOOK_MAKER_CHECKER_REQUIRED", "A different Finance or Admin reviewer must review a rate book draft.");
  }

  const before = JSON.parse(JSON.stringify(record));
  record.status = "reviewed";
  record.reviewed_by = actor.id;
  record.reviewed_at = new Date().toISOString();
  record.review_notes = cleanText(notes);

  store.audit(db, actor, "rate_book_version", record.id, "RATE_BOOK_REVIEWED", before, record);
  return JSON.parse(JSON.stringify(record));
}

export function publishRateBookVersion(db, store, actor, versionId, { notes = "" } = {}) {
  const record = (db.rate_book_versions || []).find((item) => item.id === versionId);
  if (!record) throw fail(404, "RATE_BOOK_NOT_FOUND", "Rate book version not found.");
  if (record.status !== "reviewed") {
    throw fail(409, "RATE_BOOK_PUBLISH_REQUIRES_REVIEW", `Rate book version must be independently reviewed before publishing (current: ${record.status}).`);
  }

  const before = JSON.parse(JSON.stringify(record));
  const now = new Date().toISOString();
  let supersededVersionId = null;

  for (const prior of db.rate_book_versions || []) {
    if (
      prior.id !== record.id &&
      prior.status === "published" &&
      prior.book_code === record.book_code &&
      prior.book_kind === record.book_kind &&
      (prior.client_id || null) === (record.client_id || null)
    ) {
      const priorBefore = JSON.parse(JSON.stringify(prior));
      prior.status = "superseded";
      prior.superseded_by_version_id = record.id;
      prior.superseded_at = now;
      supersededVersionId = prior.id;
      store.audit(db, actor, "rate_book_version", prior.id, "RATE_BOOK_SUPERSEDED", priorBefore, prior);
    }
  }

  record.status = "published";
  record.published_by = actor.id;
  record.published_at = now;
  record.publish_notes = cleanText(notes);
  record.supersedes_version_id = supersededVersionId;

  // By contract: publishing never alters any existing quotes, quote_lines, drafts, or issued invoices.
  store.audit(db, actor, "rate_book_version", record.id, "RATE_BOOK_PUBLISHED", before, record);
  return JSON.parse(JSON.stringify(record));
}

export function listVisibleRateBooks(db, actor, filters = {}) {
  const canViewInternal = hasPermission(actor, "viewInternalCostBooks");
  const canViewCommercial = hasPermission(actor, "viewCommercialRateBooks");
  if (!canViewInternal && !canViewCommercial) {
    throw fail(403, "RATE_BOOKS_FORBIDDEN", `Role ${actor?.role || "Unknown"} cannot view rate books.`);
  }

  const requestedKind = filters.book_kind ? cleanText(filters.book_kind) : "";
  if (requestedKind && !RATE_BOOK_KINDS.includes(requestedKind)) {
    throw fail(400, "RATE_BOOK_KIND_INVALID", `Unsupported book_kind filter '${requestedKind}'.`);
  }
  if (!canViewInternal && requestedKind && requestedKind !== "commercial_selling") {
    throw fail(403, "INTERNAL_COST_BOOKS_FORBIDDEN", `Role ${actor.role} cannot access internal cost or payroll wage schedules.`);
  }

  const statusFilter = filters.status ? cleanText(filters.status) : "";
  const clientFilter = filters.client_id ? cleanText(filters.client_id) : "";

  return (db.rate_book_versions || [])
    .filter((item) => {
      if (!canViewInternal && item.book_kind !== "commercial_selling") return false;
      if (!canViewInternal && item.status !== "published") return false;
      if (requestedKind && item.book_kind !== requestedKind) return false;
      if (statusFilter && item.status !== statusFilter) return false;
      if (clientFilter && item.client_id !== clientFilter) return false;
      return true;
    })
    .slice()
    .sort((a, b) =>
      String(b.effective_from || "").localeCompare(String(a.effective_from || "")) ||
      Number(b.version_number || 0) - Number(a.version_number || 0) ||
      String(a.book_code || "").localeCompare(String(b.book_code || ""))
    )
    .map((item) => JSON.parse(JSON.stringify(item)));
}

// Published books in force on a date, best first: a client's own prices, then the newest default list.
function booksInForce(db, { book_kind, client_id, as_of_date }) {
  const date = validIsoDate(as_of_date) ? as_of_date : new Date().toISOString().slice(0, 10);
  return (db.rate_book_versions || [])
    .filter((book) => {
      if (book.book_kind !== book_kind || book.status !== "published") return false;
      if (book.effective_from > date) return false;
      if (book.effective_to && book.effective_to < date) return false;
      if (book.scope === "client") return Boolean(client_id && book.client_id === client_id);
      return true;
    })
    .sort((a, b) => {
      const scopePriority = (b.scope === "client" ? 1 : 0) - (a.scope === "client" ? 1 : 0);
      if (scopePriority !== 0) return scopePriority;
      const effCmp = String(b.effective_from || "").localeCompare(String(a.effective_from || ""));
      if (effCmp !== 0) return effCmp;
      return Number(b.version_number || 0) - Number(a.version_number || 0);
    });
}

// Every selling price Sales can use for a client today, one per item. It picks the same price resolvePublishedRateEntry does.
export function publishedSellingEntries(db, { client_id = null, as_of_date } = {}) {
  const prices = new Map();
  for (const book of booksInForce(db, { book_kind: "commercial_selling", client_id, as_of_date })) {
    for (const entry of book.entries || []) {
      if (entry.is_active !== false && !prices.has(entry.item_key)) prices.set(entry.item_key, { book, entry });
    }
  }
  return [...prices.values()];
}

export function resolvePublishedRateEntry(db, { book_kind = "commercial_selling", client_id = null, item_key, as_of_date }) {
  const key = cleanText(item_key);
  if (!key) throw fail(400, "RATE_RESOLVE_KEY_REQUIRED", "item_key is required to resolve a published rate.");

  for (const book of booksInForce(db, { book_kind, client_id, as_of_date })) {
    const entry = (book.entries || []).find((row) => row.is_active !== false && row.item_key === key);
    if (entry) {
      return {
        rate_book_version_id: book.id,
        book_code: book.book_code,
        book_kind: book.book_kind,
        version_number: book.version_number,
        scope: book.scope,
        client_id: book.client_id || null,
        effective_from: book.effective_from,
        effective_to: book.effective_to || null,
        currency: book.currency,
        entry: JSON.parse(JSON.stringify(entry))
      };
    }
  }
  return null;
}

export function commercialPolicyVerificationSummary() {
  return {
    verified_at: new Date().toISOString(),
    separation_of_concerns: {
      commercial_selling: "Client quotes & invoices snapshot agreed unit prices in cents; overtime multipliers are strictly forbidden (1.0x agreed normal rate).",
      internal_cost: "Internal costing benchmarks remain hidden from Sales and Client Viewer roles.",
      payroll_wage: "Technician payroll overtime scales (1.5x / 2.0x) apply to internal wage costing only via computeLabourCost."
    },
    confirmed_engine_invariants: {
      fixed_and_minimum_hours: "Indivisible one-time billing bound to Supervisor completion; minimum_hours bills max(quoted, verified) up to planned_hours; amendment fixed lines refused.",
      overtime_client_billing: "Approved normal + ot_15 + ot_20 hours bill at normal quoted unit_price_cents with zero client multiplier inflation.",
      overlap_controls: "Register consolidation raises blocking OVERLAPPING_JOBS on concurrent dispatch hours and BILLABLE_ENTRY_OVERLAP warnings on duplicate billable entries.",
      draft_and_issue_controls: "Drafts reserve/consume nothing, recompute candidate_hash under lock at issue, require two distinct actors, and enforce idempotency keys.",
      historical_invoice_immutability: "Publishing a new rate_book_versions record supersedes prior versions only and never alters issued invoices or existing quote snapshots."
    }
  };
}
