import test from "node:test";
import assert from "node:assert/strict";
import { createLead } from "../src/controllers/coreController.js";
import { createQuote, listQuoteItemOptions, updateQuote } from "../src/controllers/quoteController.js";
import { previewPriceList } from "../src/controllers/rateBooksController.js";
import { convertServiceRequestToLead, submitServiceRequest } from "../src/controllers/serviceRequestsController.js";
import { redactClientForbiddenFields } from "../src/clientAllowlist.js";
import { readPriceList } from "../src/importers/priceListImport.js";
import { canonicalLeadFields, leadRequestHash } from "../src/idempotency.js";
import { canonicalUnit, recognisedUnit } from "../src/quoteCalculation.js";
import { createRateBookDraft, publishRateBookVersion, resolvePublishedRateEntry, reviewRateBookVersion } from "../src/rateBooks.js";
import { CreateLeadSchema, CreateQuoteSchema, CreateServiceRequestSchema } from "../src/schemas.js";

process.env.VITE_ORAC_RECORD_TRAIL_V1 = "enabled";
process.env.ORAC_RECORD_TRAIL_V1 = "enabled";

const users = [
  { id: "u_sales", role: "Sales", is_active: true }, { id: "u_fin1", role: "Finance", is_active: true },
  { id: "u_fin2", role: "Finance", is_active: true }, { id: "u_client", role: "Client Viewer", client_id: "c1", is_active: true },
  { id: "u_ops", role: "Operations", is_active: true }
];

function setup() {
  let n = 0;
  const db = {
    users, clients: [{ id: "c1", name: "Fictional Mine", is_active: true }, { id: "c2", name: "Other Fictional Mine", is_active: true }],
    leads: [], quotes: [], quote_lines: [], idempotency_keys: [], service_requests: [], mine_sites: [], plants: [], plant_sections: [],
    equipment_tags: [], audit_logs: [], rate_book_versions: [],
    stock_items: [
      { id: "s1", item_code: "BRG-1", item_name: "Plummer block bearing", unit_of_measure: "each", unit_cost: 41.5, quantity_on_hand: 3 },
      { id: "s2", item_code: "OIL-9", item_name: "Gear oil", unit_of_measure: "drums", unit_cost: 99 },
      { id: "s3", item_code: "OLD-1", item_name: "Old part", unit_of_measure: "each", is_active: false }
    ],
    catalog_items: [
      { id: "k1", item_code: "brg-1", item_name: "Same bearing in the catalog", unit_of_measure: "each", unit_price: 60 },
      { id: "k2", item_code: "IDL-2", item_name: "Conveyor idler", unit_of_measure: "each", unit_price: 75 }
    ],
    vehicles: [{ id: "v1", plate_number: "TST 001", make: "Test", model: "Crane 20T", status: "AVAILABLE" }]
  };
  const store = { id: (prefix) => `${prefix}_${(n += 1)}`, audit: (target, actor, type, id, action) => { target.audit_logs.push({ type, id, action }); } };
  const send = (handler, userId, extra = {}) => {
    const out = { status: 200 };
    const res = { status(code) { out.status = code; return res; }, json(body) { out.body = body; return res; }, setHeader() {} };
    handler({ db, store, user: userId ? { id: userId } : undefined, body: {}, query: {}, params: {}, headers: {}, ...extra }, res);
    return out;
  };
  const publish = (payload) => {
    const draft = createRateBookDraft(db, store, users[1], { book_kind: "commercial_selling", scope: "default", effective_from: "2026-01-01", title: "Prices", ...payload });
    reviewRateBookVersion(db, store, users[2], draft.id);
    return publishRateBookVersion(db, store, users[1], draft.id);
  };
  return { db, store, send, publish };
}
const price = (item_key, cents, unit = "each", more = {}) => ({ item_key, description: `${item_key} description`, unit_rate_cents: cents, unit_of_measure: unit, pricing_basis: "material", ...more });

test("the item list puts approved prices first, joins every other list, and shows each item once", () => {
  const { send, publish } = setup();
  publish({ book_code: "STD", entries: [price("IDL-2", 8250), price("Fitter", 1400, "hours", { pricing_basis: "hourly" })] });
  const { body } = send(listQuoteItemOptions, "u_sales", { query: { client_id: "c1" } });
  const byCode = new Map(body.data.map((item) => [item.code, item]));
  assert.deepEqual(body.data.slice(0, 2).map((item) => [item.type, item.code, item.unit_price]), [["price_list", "IDL-2", 82.5], ["price_list", "Fitter", 14]]);
  assert.equal(body.data.filter((item) => item.code.toLowerCase() === "brg-1").length, 1);
  assert.equal(body.data.filter((item) => item.code === "Fitter").length, 1);
  assert.deepEqual([byCode.get("BRG-1").type, byCode.get("BRG-1").unit_price], ["stock", null]);
  assert.equal(byCode.get("TST 001").description, "Test Crane 20T hire");
  assert.equal(byCode.get("Welder").unit_of_measure, "hours");
  assert.equal(byCode.has("OLD-1"), false);
  assert.equal(byCode.get("OIL-9").unit_to_check, "drums");
});

test("the item list never carries a cost, a stock level or a catalog price", () => {
  const { send } = setup();
  const { body } = send(listQuoteItemOptions, "u_sales");
  const words = JSON.stringify(body.data);
  for (const hidden of ["unit_cost", "quantity_on_hand", "41.5", "99", "60", "75"]) assert.equal(words.includes(hidden), false, hidden);
});

test("only people who may create quotations can read the item list", () => {
  const { send } = setup();
  for (const id of ["u_client", "u_ops"]) assert.throws(() => send(listQuoteItemOptions, id), /permission|not allowed|cannot|forbidden|Role/i);
  assert.equal(send(listQuoteItemOptions, "u_sales", { query: { client_id: "missing" } }).status, 404);
});

test("a client's own price wins, and other clients keep the normal price", () => {
  const { db, send, publish } = setup();
  publish({ book_code: "STD", entries: [price("IDL-2", 8250)] });
  publish({ book_code: "C1-LIST", scope: "client", client_id: "c1", entries: [price("IDL-2", 7000)] });
  for (const [client, expected] of [["c1", 70], ["c2", 82.5]]) {
    const item = send(listQuoteItemOptions, "u_sales", { query: { client_id: client } }).body.data.find((row) => row.code === "IDL-2");
    assert.equal(item.unit_price, expected);
    assert.equal(resolvePublishedRateEntry(db, { client_id: client, item_key: "IDL-2" }).entry.unit_rate_cents, expected * 100);
  }
});

const line = (more) => ({ description: "Line", quantity: 2, unit_price: 0, unit_of_measure: "each", ...more });

test("each saved line keeps where its item and its price came from", () => {
  const { db, send, publish } = setup();
  publish({ book_code: "STD", entries: [price("IDL-2", 8250)] });
  const parsed = CreateQuoteSchema.parse({
    client_id: "c1",
    lines: [
      line({ rate_item_key: "IDL-2", unit_price: 82.5 }),
      line({ item_source_type: "stock", item_source_id: "s1", unit_price: 90 }),
      line({ item_source_type: "other", description: "New item", unit_price: 12 }),
      line({ description: "Typed the old way", unit_price: 5 })
    ]
  });
  const { status, body } = send(createQuote, "u_sales", { body: parsed });
  assert.equal(status, 200, body.message);
  assert.equal(body.data.pre_tax_total_cents, 2 * (8250 + 9000 + 1200 + 500));
  const saved = db.quote_lines.map((row) => [row.item_source_type, row.item_code ?? null, row.price_source, row.rate_book_code ?? null, row.rate_book_version_number ?? null]);
  assert.deepEqual(saved, [
    ["price_list", "IDL-2", "price_list", "STD", 1], ["stock", "BRG-1", "typed", null, null],
    ["other", null, "typed", null, null], ["other", null, "typed", null, null]
  ]);
});

test("a price-list line cannot be saved at another price", () => {
  const { db, send, publish } = setup();
  publish({ book_code: "STD", entries: [price("IDL-2", 8250)] });
  const refused = send(createQuote, "u_sales", { body: { client_id: "c1", lines: [line({ rate_item_key: "IDL-2", unit_price: 1 })] } });
  assert.equal(refused.status, 400);
  assert.equal(db.quotes.length, 0);
});

test("an item that is not in the list is refused, but one removed later does not block editing the draft", () => {
  const { db, send } = setup();
  assert.match(send(createQuote, "u_sales", { body: { client_id: "c1", lines: [line({ item_source_type: "stock", item_source_id: "nope" })] } }).body.message, /choose Other/);
  const lines = [line({ item_source_type: "vehicle", item_source_id: "v1", unit_price: 300 })];
  const { body } = send(createQuote, "u_sales", { body: { client_id: "c1", lines } });
  db.vehicles = [];
  const edited = send(updateQuote, "u_sales", { params: { id: body.data.id }, body: { lines: [{ ...lines[0], quantity: 3 }] } });
  assert.equal(edited.status, 200, edited.body.message);
  assert.deepEqual(db.quote_lines.map((row) => [row.item_code, row.quantity]), [["TST 001", 3]]);
});

test("clients never see how ORAC found an item or its price", () => {
  const shown = redactClientForbiddenFields({ description: "Idler", item_code: "IDL-2", price_source: "typed", item_source_type: "stock", item_source_id: "s1", rate_book_code: "STD", rate_book_version_number: 1 });
  assert.deepEqual(shown, { description: "Idler", item_code: "IDL-2" });
});

const wanted = [{ description: "Conveyor idler", quantity: 12, unit: "each" }, { description: "Belt splice" }];

test("the website and the client portal send the same items, and both reach the Sales lead unchanged", () => {
  const { db, send } = setup();
  const web = CreateLeadSchema.parse({ company_name: "Fictional Mine", contact_name: "Test", email: "t@example.invalid", service_need: "Idlers", requested_items: wanted });
  send(createLead, null, { body: web });
  const request = CreateServiceRequestSchema.parse({ title: "Idlers", service_need: "Idlers", requested_items: wanted });
  const created = send((req, res) => submitServiceRequest(req, res), "u_client", { body: request });
  assert.equal(created.status, 201, created.body.message);
  db.service_requests[0].status = "Accepted";
  const converted = send(convertServiceRequestToLead, "u_sales", { params: { id: db.service_requests[0].id } });
  assert.equal(converted.status, 201, converted.body.message);
  const expected = [{ description: "Conveyor idler", quantity: 12, unit: "each" }, { description: "Belt splice", quantity: null, unit: "" }];
  assert.deepEqual(db.leads.map((lead) => lead.requested_items), [expected, expected]);
  assert.deepEqual(created.body.data.requested_items, expected);
});

test("requested items carry no price and stay within limits", () => {
  const lead = { company_name: "A", contact_name: "B", email: "t@example.invalid", service_need: "C" };
  for (const items of [[{ description: "X", unit_price: 5 }], [{ description: " " }], [{ description: "X", quantity: 0 }], [{ description: "X", quantity: -1 }], Array(41).fill({ description: "X" })]) {
    assert.equal(CreateLeadSchema.safeParse({ ...lead, requested_items: items }).success, false);
  }
  assert.equal(CreateLeadSchema.safeParse(lead).success, true);
});

test("a retried enquiry matches only when its items match, and old enquiries keep their fingerprint", () => {
  const lead = { company_name: "A", contact_name: "B", email: "t@example.invalid", service_need: "C" };
  const hash = (more) => leadRequestHash(canonicalLeadFields({ ...lead, ...more }));
  assert.equal(hash({ requested_items: [] }), hash({}));
  assert.notEqual(hash({ requested_items: wanted }), hash({}));
  assert.equal(hash({ requested_items: wanted }), hash({ requested_items: [{ unit: "each", quantity: 12, description: "Conveyor idler" }, { description: "Belt splice", unit: "" }] }));
  assert.notEqual(hash({ requested_items: wanted }), hash({ requested_items: [{ ...wanted[0], quantity: 13 }, wanted[1]] }));
});

test("units: common spellings are understood, and an unknown unit is reported instead of guessed", () => {
  for (const [typed, unit] of [["EA", "each"], ["Hrs", "hours"], ["m", "metres"], ["Litres", "litres"], ["t", "tonnes"], ["kgs.", "kg"], ["months", "months"]]) assert.equal(recognisedUnit(typed), unit, typed);
  for (const typed of ["drums", "", null]) assert.equal(recognisedUnit(typed), null);
  assert.equal(canonicalUnit("drums"), "each");
});

test("a full price list is read from a Pastel or Excel style CSV", () => {
  const csv = '\uFEFFItem Code,Description,Unit,Selling Price (Excl),Last Cost,Type\r\nIDL-2,"Idler, 127mm",Each,"1,234.50",900,Stock\r\nFITTER,Fitter labour,Hrs,14,,Labour\r\nCRANE,Crane call-out,trip,$250.00,,Fixed\r\n\r\n';
  const list = readPriceList(csv);
  assert.deepEqual(list.problems, []);
  assert.deepEqual(list.entries.map((e) => [e.item_key, e.description, e.unit_of_measure, e.unit_rate_cents, e.pricing_basis]), [
    ["IDL-2", "Idler, 127mm", "each", 123450, "material"], ["FITTER", "Fitter labour", "hours", 1400, "hourly"], ["CRANE", "Crane call-out", "trips", 25000, "fixed"]
  ]);
  assert.deepEqual(list.ignored_columns, ["Last Cost"]);
  const { db, store } = setup();
  assert.equal(createRateBookDraft(db, store, users[1], { book_code: "PASTEL", book_kind: "commercial_selling", title: "Pastel", effective_from: "2026-01-01", entries: list.entries }).entries.length, 3);
});

test("a row that could cause a wrong price is left out and explained, never guessed", () => {
  const list = readPriceList("code,description,unit,price\nA,Good,each,10\nB,No price,each,\nC,Zero,each,0\nD,Odd unit,drums,5\nA,Repeat,each,11\nE,Three decimals,each,1.005\nF,Words,each,call us\n,No code,each,4\nG,Comma,each,1,50\nH,,each,3");
  assert.deepEqual(list.entries.map((e) => e.item_key), ["A"]);
  assert.deepEqual(list.problems.map((p) => p.line), [3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.match(list.problems[2].message, /Line 5 uses a unit ORAC does not know: "drums"/);
  assert.match(list.problems[3].message, /repeats the item code on line 2/);
});

test("a file with the wrong kind of price is refused with a plain reason", () => {
  for (const [csv, reason] of [
    ["", /empty/], ["code,description,unit,price incl vat\nA,B,each,5", /before VAT/], ["code,description,unit\nA,B,each", /price before VAT/],
    ["code,description,unit,price,selling price\nA,B,each,5,6", /Two columns could be the price/], ["code;description;unit;price\nA;B;each;5", /semicolon/]
  ]) assert.throws(() => readPriceList(csv), reason);
});

test("only Finance and Admin can read a price-list file into ORAC", () => {
  const { db, send } = setup();
  const body = { csv_content: "code,description,unit,price\nA,Good,each,10" };
  assert.equal(send(previewPriceList, "u_fin1", { body }).body.data.entries.length, 1);
  assert.throws(() => send(previewPriceList, "u_sales", { body }));
  assert.equal(db.rate_book_versions.length, 0);
});
