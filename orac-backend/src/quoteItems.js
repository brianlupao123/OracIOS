import { recognisedUnit } from "./quoteCalculation.js";
import { publishedSellingEntries } from "./rateBooks.js";
import { TECHNICIAN_TRADES } from "./trades.js";

// Everything Sales can put on a quotation line, in one list: approved prices first, then stores items, vehicles and
// trades that have no approved price yet. Costs, stock levels and catalog prices are left out,
// so a cost can never be quoted by mistake. An item outside every list is quoted as "other", with its details typed in.
export const QUOTE_ITEM_SOURCES = Object.freeze(["stock", "catalog", "vehicle", "trade", "other"]);

const text = (value) => String(value ?? "").trim();
const key = (value) => text(value).toLowerCase();
const inUse = (record) => record && record.is_active !== false;

// The one place that turns a stored record into quotation wording. Returns null when the record is gone.
export function quoteItemFrom(db, type, id) {
  if (type === "trade") {
    return TECHNICIAN_TRADES.includes(id)
      ? { type, id, code: id, description: `${id} labour`, unit_of_measure: "hours", cost_type: "labour", resource_role: id }
      : null;
  }
  if (type === "vehicle") {
    const vehicle = (db.vehicles || []).find((item) => item.id === id && inUse(item));
    return vehicle
      ? {
          type, id, code: text(vehicle.plate_number), description: `${[vehicle.make, vehicle.model].map(text).filter(Boolean).join(" ")} hire`,
          unit_of_measure: "days", cost_type: "equipment", resource_role: ""
        }
      : null;
  }
  const collection = { stock: db.stock_items, catalog: db.catalog_items }[type];
  const item = (collection || []).find((record) => record.id === id && inUse(record));
  if (!item) return null;
  const unit = recognisedUnit(item.unit_of_measure);
  return {
    type, id, code: text(item.item_code), description: text(item.item_name) || text(item.item_code),
    unit_of_measure: unit || "each", cost_type: "material", resource_role: "",
    // Say so instead of quietly changing "litres" to "each".
    ...(unit ? {} : { unit_to_check: text(item.unit_of_measure) })
  };
}

export function quoteItemOptions(db, { clientId = null } = {}) {
  const priced = publishedSellingEntries(db, { client_id: clientId }).map(({ book, entry }) => ({
    type: "price_list", id: entry.item_key, code: entry.item_key, description: entry.description,
    unit_of_measure: entry.unit_of_measure, cost_type: entry.pricing_basis === "material" ? "material" : "labour",
    resource_role: "", unit_price: entry.unit_rate_cents / 100,
    price_list: { code: book.book_code, title: book.title, version: book.version_number, effective_from: book.effective_from, for_this_client: book.scope === "client" }
  }));
  const taken = new Set(priced.map((item) => key(item.code)));
  const unpriced = [];
  for (const [type, ids] of [
    ["stock", (db.stock_items || []).map((item) => item.id)],
    ["catalog", (db.catalog_items || []).map((item) => item.id)],
    ["vehicle", (db.vehicles || []).map((item) => item.id)],
    ["trade", TECHNICIAN_TRADES]
  ]) {
    for (const id of ids) {
      const item = quoteItemFrom(db, type, id);
      // The same code in stores, the catalog and the price list is one item, not three.
      if (!item || taken.has(key(item.code))) continue;
      if (item.code) taken.add(key(item.code));
      unpriced.push({ ...item, unit_price: null });
    }
  }
  return [...priced, ...unpriced];
}

// What is kept on the saved line, so anyone can later see which item it was and where its price came from.
export function lineSource(db, line, existingLines = []) {
  if (line.rate_item_key) {
    return { item_source_type: "price_list", item_code: line.rate_item_key, price_source: "price_list" };
  }
  const type = line.item_source_type || "other";
  if (type === "other") return { item_source_type: "other", price_source: "typed" };
  const item = quoteItemFrom(db, type, line.item_source_id);
  if (item) return { item_source_type: type, item_source_id: item.id, item_code: item.code || null, price_source: "typed" };
  // A record removed after the draft was saved must not stop Sales from editing the draft.
  const saved = existingLines.find((row) => row.item_source_type === type && row.item_source_id === line.item_source_id);
  if (saved) return { item_source_type: type, item_source_id: saved.item_source_id, item_code: saved.item_code || null, price_source: "typed" };
  throw new Error(`"${line.description}" is no longer in the ${type} list. Choose the item again, or choose Other.`);
}
