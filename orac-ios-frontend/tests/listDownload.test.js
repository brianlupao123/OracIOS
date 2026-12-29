import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { cellText, downloadColumns, itemsText, listCsv } from "../src/listDownload.js";

const read = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
const element = (children, props = {}) => ({ type: "span", props: { ...props, children } });

test("a list becomes a file Excel reads: headings, one row each, numbers kept as numbers", () => {
  const columns = downloadColumns([
    { key: "plate_number", title: "Plate" },
    { key: "vehicle", title: "Vehicle", render: (row) => `${row.make} ${row.model}` },
    { key: "vehicle_type", title: "Type", render: (row) => row.vehicle_type },
    { key: "total", title: "Total", render: (row) => `$${row.total.toFixed(2)}` },
    { key: "expiry", title: "Expiry", render: () => element(["Expired", element(" 3 days ago")]) },
    { key: "actions", title: "Actions", render: () => element("Edit") }
  ], [{ title: "Items", value: (row) => itemsText(row.items) }], true);
  const csv = listCsv(columns, [{ plate_number: "TST 001", make: "Test", model: "One", vehicle_type: "4X4_FIELD_BAKKIE", total: 1234.5, items: [{ item_code: "BRG-1", quantity_ordered: 4 }, { item_name: "Oil" }] }]);
  assert.equal(csv, '\uFEFF"Plate","Vehicle","Type","Total","Expiry","Items"\r\n"TST 001","Test One","4X4 FIELD BAKKIE","1234.5","Expired 3 days ago","BRG-1 (4), Oil"\r\n');
});

test("columns that read the value instead of the row work too", () => {
  const [column] = downloadColumns([{ key: "trades", title: "Trades", render: (value) => value.map((name) => element(name)) }]);
  assert.equal(column.value({ trades: ["Fitter", "Rigger"] }), "Fitter Rigger");
});

test("a yes/no cell uses the page's words, a form gives its own value, and times are in Harare time", () => {
  const columns = downloadColumns([
    { key: "medical", title: "Medical", render: (value) => element(value ? "PASSED" : "FAILED") },
    { key: "licence", title: "Licence", render: () => element("Save expiry"), download: (row) => row.licence || "Missing" },
    { key: "inspected_at", title: "Inspected", render: (value) => value }
  ]);
  const lines = listCsv(columns, [{ medical: false, inspected_at: "2026-12-29T22:30:00.000Z" }, { medical: true, licence: "2027-01-31", inspected_at: "2026-12-29" }]).split("\r\n");
  assert.deepEqual(lines.slice(1, 3), ['"FAILED","Missing","2026-12-30 00:30"', '"PASSED","2027-01-31","2026-12-29"']);
});

test("typed text can never run as a formula in the spreadsheet", () => {
  const csv = listCsv([{ title: "Note", value: (row) => row.note }], [{ note: '=HYPERLINK("x")' }, { note: -5 }, { note: null }, { note: 'say "hi", ok' }]);
  assert.deepEqual(csv.split("\r\n").slice(1, 5), ['"\'=HYPERLINK(""x"")"', '"-5"', '""', '"say ""hi"", ok"']);
});

test("codes and numbers leave exactly as they are stored", () => {
  const columns = [...downloadColumns([{ key: "item_code", title: "Code" }, { key: "status", title: "Status" }]), { title: "Same code", value: (row) => row.item_code }];
  assert.match(listCsv(columns, [{ item_code: "BRG_12_A", status: "PENDING_APPROVAL" }]), /"BRG_12_A","PENDING APPROVAL","BRG_12_A"/);
});

test("empty and unusual cells become plain text", () => {
  for (const [node, text] of [[null, ""], [undefined, ""], [true, ""], [0, "0"], [element(undefined), ""], [[1, null, "a"], "1 a"]]) assert.equal(cellText(node), text);
});

test("every office can download its lists, without unit costs or private HR notes", () => {
  const names = ["pages/ProcurementPage.jsx", "pages/FleetManagementPage.jsx", "pages/HseCompliancePage.jsx", "pages/ArtisanVaultPage.jsx"].flatMap((file) => [...read(file).matchAll(/ download="([a-z-]+)"/g)].map((m) => m[1]));
  assert.deepEqual(names.sort(), ["goods-received", "incidents", "mine-inductions", "ppe-checks", "purchase-requests", "qualifications", "store-issues", "supplier-orders", "toolbox-talks", "vehicles"]);
  const stock = read("pages/InventoryPage.jsx").match(/const STOCK_COLUMNS = \[[\s\S]*?\n\];/)[0];
  assert.doesNotMatch(stock, /unit_cost/);
  const staff = read("features/office-directory/HrEmploymentPanel.jsx").match(/const STAFF_COLUMNS = [\s\S]*?;/)[0];
  assert.doesNotMatch(staff, /hr_note|national_id|bank/);
  assert.match(read("components/CorrectiveActionsPanel.jsx"), /name="corrective-actions"/);
});
