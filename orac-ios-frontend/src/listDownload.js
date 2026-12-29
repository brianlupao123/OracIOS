// Turns a list already on screen into a CSV file for Excel. It holds only what the server sent to this person, so it
// never shows more than the page does.
import { csvCell } from "./csvSafe.js";
import { BUSINESS_TZ } from "./lib/format.js";

// Columns made of buttons have nothing to export.
const BUTTONS = new Set(["actions", "document"]);
// Yes/no values are left to the table's own words, such as PASSED or FAILED.
const isPlain = (value) => ["string", "number"].includes(typeof value) && value !== "";
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(Z|[+-]\d{2}:\d{2})$/;
// "2026-12-29 12:00", which Excel sorts as a date.
const harareTime = new Intl.DateTimeFormat("sv-SE", { timeZone: BUSINESS_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });

const inHarareTime = (value) => (typeof value === "string" && TIMESTAMP.test(value) && !Number.isNaN(Date.parse(value))
  ? harareTime.format(new Date(value)) : value);

// "4X4_FIELD_BAKKIE" is easier to read as "4X4 FIELD BAKKIE". Only for these columns: an item code or a document
// number must leave exactly as it is stored.
const WORD_COLUMNS = /(type|status|severity|site|discipline|priority)$/;
const spaced = (key, value) => (WORD_COLUMNS.test(key) && typeof value === "string" ? value.replace(/_/g, " ") : value);

// The words inside a table cell, whatever it is wrapped in.
export function cellText(node) {
  if (Array.isArray(node)) return node.map(cellText).filter(Boolean).join(" ");
  if (node && typeof node === "object") return cellText(node.props?.children);
  return typeof node === "string" || typeof node === "number" ? String(node).trim() : "";
}

const quantityOf = (item) => item.quantity ?? item.quantity_ordered ?? item.quantity_requested ?? item.quantity_received ?? item.quantity_issued;

// "BRG-1 (4), OIL-9 (2)" for a purchase, a delivery or an issue.
export const itemsText = (items) => (items || []).map((item) => {
  const quantity = quantityOf(item);
  return `${item.item_code || item.item_name || item.description || "Item"}${quantity === undefined ? "" : ` (${quantity})`}`;
}).join(", ");

// A table's own columns, plus any extra ones, as { title, value(row) }. A stored value is used before its display text,
// so amounts stay numbers in Excel. A column that shows a form gives its own download(row).
export function downloadColumns(columns, extra = [], renderFromRow = false) {
  return [
    ...columns.filter((column) => !BUTTONS.has(column.key)).map((column) => ({
      title: column.title || column.label,
      value: (row) => {
        if (column.download) return column.download(row);
        if (isPlain(row[column.key]) || !column.render) return spaced(column.key, row[column.key]);
        return cellText(column.render(renderFromRow ? row : row[column.key], row));
      }
    })),
    ...extra
  ];
}

export function listCsv(columns, rows) {
  const lines = [columns.map((column) => column.title), ...rows.map((row) => columns.map((column) => inHarareTime(column.value(row)) ?? ""))];
  // The mark at the start makes Excel read names with accents correctly.
  return `\uFEFF${lines.map((cells) => cells.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

export function saveCsv(fileName, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  Object.assign(document.createElement("a"), { href: url, download: fileName }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
