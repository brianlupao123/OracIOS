import test from "node:test";
import assert from "node:assert/strict";
import { createQuote, createQuoteRevision } from "../src/controllers/quoteController.js";
import { createRateBookDraft, publishRateBookVersion, reviewRateBookVersion } from "../src/rateBooks.js";
import { CreateQuoteRevisionSchema } from "../src/schemas.js";
import { V5_MASTER_FLAG } from "../src/v5CommercialWorkflow.js";
import { buildV5InvoicePreview } from "../src/v5InvoicePreview.js";

process.env[V5_MASTER_FLAG] = "enabled";

const users = [
  { id: "u_sales", role: "Sales", is_active: true }, { id: "u_fin1", role: "Finance", is_active: true }, { id: "u_fin2", role: "Finance", is_active: true }
];

function setup() {
  let n = 0;
  const db = {
    users, company_profile: {}, clients: [{ id: "c1", name: "Fictional Mine", primary_sales_owner_id: "u_sales" }], leads: [], quotes: [], quote_lines: [], mine_sites: [],
    equipment_tags: [], purchase_orders: [], audit_logs: [], rate_book_versions: [], stock_items: [{ id: "s1", item_code: "BRG-1", item_name: "Bearing", unit_of_measure: "each" }]
  };
  const store = { id: (prefix) => `${prefix}_${(n += 1)}`, audit: () => {} };
  const send = (handler, extra) => {
    const out = { status: 200 };
    const res = { status(code) { out.status = code; return res; }, json(body) { out.body = body; return res; } };
    handler({ db, store, user: { id: "u_sales" }, query: {}, params: {}, body: {}, ...extra }, res);
    return out;
  };
  const publish = (cents) => {
    const draft = createRateBookDraft(db, store, users[1], { book_code: "STD", book_kind: "commercial_selling", title: "T", scope: "default", effective_from: "2026-01-01", entries: [{ item_key: "FIT", description: "Fitter", unit_of_measure: "hours", unit_rate_cents: cents, pricing_basis: "hourly" }] });
    reviewRateBookVersion(db, store, users[2], draft.id);
    publishRateBookVersion(db, store, users[1], draft.id);
  };
  publish(1400);
  const original = send(createQuote, { body: {
    client_id: "c1", discount_percent: 10, validity_days: 45, scope_summary: "Pump repair", assumptions: "Client gives access",
    work_packages: [{ id: "wp_01", title: "Strip", name: "Strip" }, { id: "wp_02", title: "Rebuild", name: "Rebuild" }],
    lines: [
      { description: "Fitter", quantity: 20, unit_price: 14, unit_of_measure: "hours", cost_type: "labour", resource_role: "Fitter", work_package_id: "wp_02", rate_item_key: "FIT" },
      { description: "Bearing", quantity: 2, unit_price: 90, unit_of_measure: "each", cost_type: "material", item_source_type: "stock", item_source_id: "s1" },
      { description: "Spare seal kit", quantity: 1, unit_price: 50, unit_of_measure: "set", cost_type: "material", item_type: "optional" }
    ]
  } }).body.data;
  const linesOf = (id) => db.quote_lines.filter((line) => line.quotation_id === id);
  // What the portal sends: the lines as they are, unless a test changes them.
  const lines = linesOf(original.id).map((line) => ({
    description: line.description, quantity: line.quantity, unit_price: line.unit_price, unit_of_measure: line.unit_of_measure, cost_type: line.cost_type,
    ...(line.resource_role ? { resource_role: line.resource_role } : {}), work_package_id: line.work_package_id, item_type: line.item_type,
    ...(line.rate_item_key ? { rate_item_key: line.rate_item_key, rate_source_line_id: line.id } : { item_source_type: line.item_source_type, ...(line.item_source_id ? { item_source_id: line.item_source_id } : {}) }),
    pricing_basis: line.unit_of_measure === "hours" ? "hourly" : "material"
  }));
  const revise = (body) => {
    const parsed = CreateQuoteRevisionSchema.parse({ reason: "Client changed the scope", ...body });
    const out = send(createQuoteRevision, { params: { id: original.id }, body: parsed });
    return { ...out, quote: out.body.data, lines: out.body.data ? linesOf(out.body.data.id) : [] };
  };
  return { db, original, lines, revise, publish };
}

test("a revision with no changes keeps the discount, the total, the units and every other term", () => {
  const { original, lines, revise } = setup();
  assert.equal(original.net_subtotal_cents, 41400); // (280 + 180) less 10%
  const { status, quote, lines: saved } = revise({ lines });
  assert.equal(status, 201);
  assert.deepEqual([quote.pre_tax_total_cents, quote.discount_percent, quote.discount_cents, quote.net_subtotal_cents, quote.grand_total_cents, quote.total_amount], [46000, 10, 4600, 41400, 41400, 414]);
  assert.deepEqual([quote.validity_days, quote.scope_summary, quote.assumptions, quote.work_packages.length], [45, "Pump repair", "Client gives access", 2]);
  assert.deepEqual(saved.map((l) => [l.unit_of_measure, l.cost_type, l.resource_role, l.work_package_id, l.item_type]), [
    ["hours", "labour", "Fitter", "wp_02", "standard"], ["each", "material", null, "wp_01", "standard"], ["set", "material", null, "wp_01", "optional"]
  ]);
  assert.deepEqual(saved.map((l) => [l.price_source, l.item_code ?? null, l.rate_book_code ?? null]), [["price_list", "FIT", "STD"], ["typed", "BRG-1", null], ["typed", null, null]]);
});

test("the changes Sales makes are saved in the revision, and the original stays as it was", () => {
  const { db, original, lines, revise } = setup();
  const before = JSON.stringify(db.quote_lines.filter((line) => line.quotation_id === original.id));
  const { quote, lines: saved } = revise({ lines: [{ ...lines[0], quantity: 30 }], discount_percent: 0, validity_days: 14, scope_summary: null });
  assert.deepEqual([quote.pre_tax_total_cents, quote.discount_percent, quote.grand_total_cents, quote.validity_days, quote.scope_summary], [42000, 0, 42000, 14, null]);
  assert.equal(saved.length, 1);
  assert.equal(JSON.stringify(db.quote_lines.filter((line) => line.quotation_id === original.id)), before);
  assert.equal(db.quotes[0].discount_percent, 10);
});

test("a price already agreed is kept when the price list changes, and a new line gets the new price", () => {
  const { lines, revise, publish } = setup();
  publish(1600);
  assert.equal(revise({ lines: [lines[0]] }).lines[0].unit_price, 14);
  const fresh = { ...lines[0], rate_source_line_id: undefined };
  assert.equal(revise({ lines: [fresh] }).status, 400);
  assert.equal(revise({ lines: [{ ...fresh, unit_price: 16 }] }).lines[0].rate_book_version_number, 2);
});

test("a line that is not per hour cannot be billed by the hour", () => {
  const { lines, revise } = setup();
  const crane = { description: "Crane", quantity: 10, unit_price: 300, unit_of_measure: "days", cost_type: "equipment" };
  const refused = revise({ lines: [{ ...crane, pricing_basis: "hourly" }] });
  assert.equal(refused.status, 400);
  assert.match(refused.body.message, /priced per hour/);
  assert.equal(revise({ lines: [lines[0], { ...crane, pricing_basis: "fixed", completion_rule: "supervisor_confirmed_timesheet" }] }).status, 201);
});

test("a discounted revision is not billed at full price by the invoice step that ignores discounts", () => {
  const { db, lines, revise } = setup();
  const discounted = revise({ lines }).quote;
  const plain = revise({ lines, discount_percent: 0 }).quote;
  db.dispatch_cards = [{ id: "d1", quotation_id: discounted.id }, { id: "d2", quotation_id: plain.id }];
  const codes = (id) => buildV5InvoicePreview(db, id).data.blockers.map((item) => item.code);
  assert.ok(codes("d1").includes("V5_DISCOUNT_NOT_BILLABLE"));
  assert.equal(codes("d2").includes("V5_DISCOUNT_NOT_BILLABLE"), false);
});
