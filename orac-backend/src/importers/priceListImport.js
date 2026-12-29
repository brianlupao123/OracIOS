// Reads a price list saved as CSV (for example exported from Pastel or Excel) into price-list entries.
// It only reads: nothing is saved here. The entries go through the normal draft, review and publish steps, so a second
// person still approves every price before Sales can use it.
import { recognisedUnit } from "../quoteCalculation.js";
import { parseCsvText } from "./csvText.js";

export const PRICE_LIST_LIMITS = Object.freeze({ maxBytes: 512 * 1024, maxRows: 1000 });

// Headings seen in Excel lists and accounting exports. Compared without capitals, dots, dashes or brackets.
const HEADINGS = Object.freeze({
  code: ["item code", "code", "stock code", "inventory code", "product code", "part number", "part no", "item"],
  description: ["description", "item description", "inventory description", "item name", "name"],
  unit: ["unit", "unit of measure", "uom", "selling unit"],
  price: ["unit price", "price", "selling price", "price excl", "price exclusive", "excl price", "exclusive price",
    "selling price excl", "unit price excl", "price excl vat", "unit price excl vat", "price before vat", "unit rate", "rate"],
  type: ["type", "item type", "pricing basis"]
});
const LABELS = Object.freeze({ code: "item code", description: "description", unit: "unit", price: "price before VAT" });
const PRICE = /^\$?\s*(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/;

const heading = (cell) => String(cell).toLowerCase().replace(/[_\-./()]+/g, " ").replace(/\s+/g, " ").trim();

function fail(code, message) {
  return Object.assign(new Error(message), { status: 400, code });
}

function readHeadings(cells) {
  const names = cells.map(heading);
  const columns = {};
  for (const [field, accepted] of Object.entries(HEADINGS)) {
    const found = names.flatMap((name, index) => (accepted.includes(name) ? [index] : []));
    if (found.length > 1) throw fail("PRICE_LIST_COLUMN_REPEATED", `Two columns could be the ${LABELS[field] || field}: "${found.map((i) => cells[i].trim()).join('" and "')}". Keep one and try again.`);
    if (found.length === 1) columns[field] = found[0];
  }
  if (columns.price === undefined && names.some((name) => /\bincl/.test(name))) {
    throw fail("PRICE_LIST_VAT_INCLUSIVE", "This file only has a price that includes VAT. ORAC adds VAT itself, so export the price before VAT.");
  }
  const missing = Object.keys(LABELS).filter((field) => columns[field] === undefined);
  if (missing.length) throw fail("PRICE_LIST_COLUMN_MISSING", `The first row must name these columns: ${missing.map((field) => LABELS[field]).join(", ")}.`);
  const used = new Set(Object.values(columns));
  return { columns, ignored: cells.map((cell) => cell.trim()).filter((cell, index) => cell && !used.has(index)) };
}

function readPrice(cell) {
  const typed = cell.trim();
  if (!typed) return { problem: "has no price" };
  if (!PRICE.test(typed)) return { problem: `has a price that is not a plain amount: "${typed.slice(0, 30)}"` };
  if ((typed.split(".")[1] || "").replace(/0+$/, "").length > 2) return { problem: `has a price with more than two decimal places: ${typed.slice(0, 30)}` };
  const cents = Math.round(Number(typed.replace(/[$,\s]/g, "")) * 100);
  return cents > 0 ? { cents } : { problem: "has a price of zero" };
}

function pricingBasis(type, unit) {
  const typed = heading(type);
  if (["labour", "labor", "hourly", "service", "minimum hours"].includes(typed) && unit === "hours") return "hourly";
  if (["fixed", "fixed price"].includes(typed)) return "fixed";
  return unit === "hours" ? "hourly" : "material";
}

export function readPriceList(csvText) {
  const source = String(csvText ?? "");
  if (!source.trim()) throw fail("PRICE_LIST_EMPTY", "The file is empty.");
  if (Buffer.byteLength(source, "utf8") > PRICE_LIST_LIMITS.maxBytes) throw fail("PRICE_LIST_TOO_LARGE", "The file is larger than 512 KB.");
  const { records, unterminated } = parseCsvText(source);
  if (unterminated) throw fail("PRICE_LIST_QUOTE", "A quoted cell is not closed. Save the sheet as CSV again and retry.");
  const [first, ...rows] = records;
  if (first.cells.length === 1 && /[;\t]/.test(first.cells[0])) {
    throw fail("PRICE_LIST_SEPARATOR", "The columns are separated by a semicolon or a tab. Save the sheet as CSV (comma separated) and try again.");
  }
  if (rows.length > PRICE_LIST_LIMITS.maxRows) throw fail("PRICE_LIST_TOO_LONG", "The file has more than 1,000 items. Split it into smaller price lists.");
  const { columns, ignored } = readHeadings(first.cells);

  const entries = [];
  const problems = [];
  const seen = new Map();
  for (const row of rows) {
    if (row.cells.every((cell) => !cell.trim())) continue;
    const cell = (field) => (columns[field] === undefined ? "" : String(row.cells[columns[field]] ?? "")).trim();
    const code = cell("code");
    const description = cell("description");
    const unit = recognisedUnit(cell("unit"));
    const price = readPrice(cell("price"));
    const problem = row.malformedQuote || row.quotedBreak || row.cells.length !== first.cells.length
      ? "does not have the same columns as the first row"
      : !code ? "has no item code"
        : code.length > 128 ? "has an item code longer than 128 characters"
          : !description ? "has no description"
            : seen.has(code.toLowerCase()) ? `repeats the item code on line ${seen.get(code.toLowerCase())}`
              : !unit ? (cell("unit") ? `uses a unit ORAC does not know: "${cell("unit").slice(0, 20)}"` : "has no unit")
                : price.problem;
    if (problem) {
      problems.push({ line: row.line, code: code.slice(0, 128), message: `Line ${row.line} ${problem}.` });
      continue;
    }
    seen.set(code.toLowerCase(), row.line);
    entries.push({
      item_key: code, description, unit_of_measure: unit, unit_rate_cents: price.cents,
      pricing_basis: pricingBasis(cell("type"), unit)
    });
  }
  return { entries, problems, ignored_columns: ignored, total_rows: entries.length + problems.length };
}
