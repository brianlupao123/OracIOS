import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  applyQuoteItem, buildCreateQuotePayload, chooseOtherItem, clientNamed, EMPTY_QUOTE_LINE, matchRequestedItems, prefillFromLead, priceSourceLabel, unitDiffers
} from "../src/quoteModel.js";
import { comparePriceLists, describePriceListChange, versionInUse } from "../src/priceListModel.js";
import { buildServiceRequestPayload, EMPTY_SERVICE_REQUEST_FORM, validateServiceRequestForm } from "../src/serviceRequestModel.js";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const priced = { type: "price_list", id: "IDL-2", code: "IDL-2", description: "Conveyor idler", unit_of_measure: "each", cost_type: "material", unit_price: 82.5, price_list: {} };
const stock = { type: "stock", id: "s1", code: "BRG-1", description: "Bearing", unit_of_measure: "each", cost_type: "material", unit_price: null };
const lead = {
  id: "lead_1", company_name: "Fictional Mine (Pvt) Ltd", contact_name: "T", service_need: "Idlers please",
  requested_items: [{ description: "Conveyor idler", quantity: 12, unit: "each" }, { description: "Belt splice", quantity: null, unit: "" }]
};

test("each item a client asks for becomes its own quotation line, in the client's words", () => {
  const { lines } = prefillFromLead(lead);
  assert.deepEqual(lines.map((l) => [l.description, l.quantity, l.unit_of_measure, l.unit_price, l.requested_text]), [
    ["Conveyor idler", 12, "each", 0, "12 each · Conveyor idler"], ["Belt splice", 1, "each", 0, "quantity not given · Belt splice"]
  ]);
});

test("choosing an item fills in its details; only an approved price list fills in a price", () => {
  const line = { ...EMPTY_QUOTE_LINE, quantity: 12, unit_price: 5 };
  const fromList = applyQuoteItem(line, priced);
  assert.deepEqual([fromList.description, fromList.quantity, fromList.unit_price, fromList.rate_item_key], ["Conveyor idler", 12, 82.5, "IDL-2"]);
  const fromStores = applyQuoteItem(fromList, stock);
  assert.deepEqual([fromStores.description, fromStores.unit_price, fromStores.rate_item_key, fromStores.item_source_id], ["Bearing", 0, "", "s1"]);
});

test("choosing Other keeps what was typed but never the price of the item it replaces", () => {
  const other = chooseOtherItem(applyQuoteItem({ ...EMPTY_QUOTE_LINE }, priced));
  assert.deepEqual([other.description, other.unit_price, other.rate_item_key, other.item_source_type], ["Conveyor idler", 0, "", "other"]);
  assert.equal(chooseOtherItem({ ...EMPTY_QUOTE_LINE, description: "Typed", unit_price: 9 }).unit_price, 9);
});

test("a requested item is matched only when its words and unit are exactly the same as one item", () => {
  const { lines } = prefillFromLead(lead);
  assert.deepEqual(matchRequestedItems(lines, [priced, stock]).map((l) => l.unit_price), [82.5, 0]);
  assert.equal(matchRequestedItems(lines, [priced, { ...priced, id: "X", code: "X" }])[0].unit_price, 0);
  assert.equal(matchRequestedItems(lines, [{ ...priced, unit_of_measure: "set" }])[0].unit_price, 0);
  const chosen = [applyQuoteItem(lines[0], stock)];
  assert.deepEqual(matchRequestedItems(chosen, [priced]), chosen);
});

test("a price in another unit than the client asked for is flagged", () => {
  const [line] = prefillFromLead({ ...lead, requested_items: [{ description: "Belt", quantity: 30, unit: "metres" }] }).lines;
  assert.equal(unitDiffers(line), false);
  assert.equal(unitDiffers(applyQuoteItem(line, { ...priced, unit_of_measure: "rolls" })), true);
  assert.equal(unitDiffers(prefillFromLead({ requested_items: [{ description: "Oil", quantity: 2, unit: "drums" }] }).lines[0]), true);
});

test("a website enquiry is linked to the quotation once Sales has chosen the client", () => {
  const form = { ...prefillFromLead(lead, { linkSource: true }), unlinked_lead_id: "lead_1" };
  assert.equal(Object.hasOwn(buildCreateQuotePayload(form), "source_lead_id"), false);
  const payload = buildCreateQuotePayload({ ...form, client_id: "c1", request: lead });
  assert.equal(payload.source_lead_id, "lead_1");
  assert.doesNotMatch(JSON.stringify(payload), /requested_text|requested_unit|unlinked_lead_id|contact_name/);
});

test("the item a line came from is sent, and a price-list line sends only its price-list code", () => {
  const { lines } = buildCreateQuotePayload({ client_id: "c1", lines: [applyQuoteItem({ ...EMPTY_QUOTE_LINE }, priced), applyQuoteItem({ ...EMPTY_QUOTE_LINE }, stock), chooseOtherItem({ ...EMPTY_QUOTE_LINE, description: "New" })] });
  assert.deepEqual(lines.map((l) => [l.rate_item_key, l.item_source_type, l.item_source_id]), [["IDL-2", undefined, undefined], [undefined, "stock", "s1"], [undefined, "other", undefined]]);
});

test("a client is suggested only for one exact company name", () => {
  const clients = [{ id: "c1", name: "Fictional Mine Limited" }, { id: "c2", name: "Fictional Mine North" }];
  assert.equal(clientNamed(clients, lead.company_name).id, "c1");
  for (const name of ["Fictional", "", "Pvt Ltd", undefined]) assert.equal(clientNamed(clients, name), null);
  assert.equal(clientNamed([...clients, { id: "c3", name: "FICTIONAL MINE" }], lead.company_name), null);
});

test("every saved price says where it came from", () => {
  assert.equal(priceSourceLabel({ rate_book_version_id: "v", rate_book_code: "STD", rate_book_version_number: 3 }), "Price list STD, version 3");
  assert.equal(priceSourceLabel({ rate_book_version_id: "v" }), "Approved price list");
  assert.equal(priceSourceLabel({ price_source: "typed" }), "Price typed by Sales");
  assert.equal(priceSourceLabel({}), "");
});

test("the client portal sends items in the website's shape and refuses a row with no description", () => {
  const form = { ...EMPTY_SERVICE_REQUEST_FORM, title: "T", service_need: "N", other_location: " New shaft ", requested_items: [{ description: " Idler ", quantity: "12", unit: "each" }, { description: "", quantity: "", unit: "" }, { description: "Splice", quantity: "", unit: "" }] };
  assert.equal(validateServiceRequestForm(form), "");
  assert.deepEqual(buildServiceRequestPayload(form), { title: "T", service_need: "N", urgency: "standard", other_location: "New shaft", requested_items: [{ description: "Idler", quantity: 12, unit: "each" }, { description: "Splice" }] });
  assert.match(validateServiceRequestForm({ ...form, requested_items: [{ description: "", quantity: "3", unit: "" }] }), /Item 1: say what you need/);
  assert.match(validateServiceRequestForm({ ...form, requested_items: [{ description: "X", quantity: "0", unit: "" }] }), /more than zero/);
  assert.equal(Object.hasOwn(buildServiceRequestPayload({ title: "T", service_need: "N" }), "requested_items"), false);
});

test("a reviewer sees what a new price list would change, including prices that would disappear", () => {
  const entry = (item_key, unit_rate_cents) => ({ item_key, unit_rate_cents, unit_of_measure: "each" });
  const inUse = { id: "1", book_code: "STD", book_kind: "commercial_selling", status: "published", version_number: 1, entries: [entry("A", 100), entry("B", 200), entry("C", 300)] };
  const next = { id: "2", book_code: "STD", book_kind: "commercial_selling", status: "draft", version_number: 2, entries: [entry("A", 150), entry("D", 400)] };
  assert.equal(versionInUse([inUse, next, { ...inUse, id: "9", client_id: "c1" }], next).id, "1");
  assert.deepEqual(comparePriceLists(inUse, next), { added: ["D"], removed: ["B", "C"], changed: ["A"] });
  assert.match(describePriceListChange(inUse, next), /1 new, 1 changed, 2 removed\. Removed items can no longer be quoted/);
  assert.equal(describePriceListChange(null, next), "");
});

test("the screens use these rules", () => {
  const page = read("src/pages/QuotationsPage.jsx");
  assert.match(page, /<QuoteItemPicker/);
  assert.match(page, /<QuoteLineSources lines=\{lines\} \/>/);
  assert.match(read("src/components/QuoteItemPicker.jsx"), /Other: it is not in the list/);
  assert.match(read("src/components/ServiceRequestPanel.jsx"), /<RequestedItemsEditor/);
  assert.match(read("src/components/RateBooksPanel.jsx"), /<PriceListImport/);
});
