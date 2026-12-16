// What each role sees on the Inventory page. Sales reads stock only; Stores also sees suppliers and history; the people who
// manage stock can change it. Found in the 12-role walk: Sales could open the page, but it showed only an error.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

async function pageFor(roles) {
  const { buildSync } = createRequire(import.meta.url)("esbuild");
  const baseDir = fileURLToPath(new URL("..", import.meta.url));
  const dir = fs.mkdtempSync(path.join(baseDir, ".orac-ssr-inventory-"));
  try {
    fs.writeFileSync(path.join(dir, "in.jsx"), `import React from "react"; import { renderToStaticMarkup } from "react-dom/server"; import { MemoryRouter } from "react-router-dom";
      import InventoryPage from ${JSON.stringify(path.resolve("src/pages/InventoryPage.jsx"))};
      export const pages = ${JSON.stringify(roles)}.map((role) => renderToStaticMarkup(<MemoryRouter><InventoryPage user={{ role }} /></MemoryRouter>).replace(/<[^>]+>/g, " "));`);
    buildSync({
      entryPoints: [path.join(dir, "in.jsx")], outfile: path.join(dir, "out.mjs"), bundle: true, format: "esm", platform: "node", jsx: "automatic", absWorkingDir: baseDir, logLevel: "silent",
      external: ["react", "react-dom", "react/jsx-runtime", "react-router-dom", "react-dom/server"], define: { "import.meta.env": JSON.stringify({ PROD: false }) }
    });
    return (await import(pathToFileURL(path.join(dir, "out.mjs")).href)).pages;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("Sales reads stock, Stores also sees suppliers, and only stock managers can change it", async () => {
  const [sales, stores, operations] = await pageFor(["Sales", "Procurement & Stores", "Operations"]);
  const has = (page) => ["Suppliers", "Total value on hand", "Reconciliation", "New stock item"].map((words) => page.includes(words));
  assert.deepEqual(has(sales), [false, false, false, false]);
  assert.deepEqual(has(stores), [true, true, false, false]);
  assert.deepEqual(has(operations), [true, true, true, true]);
  assert.match(sales, /See what is in stock/);
});

test("the page asks the server only for what the role may read", () => {
  const page = fs.readFileSync(new URL("../src/pages/InventoryPage.jsx", import.meta.url), "utf8");
  assert.match(page, /Promise\.all\(seesLedger\s+\? \[inventory\.listStockItems\(\), inventory\.listSuppliers\(\)\]\s+: \[collections\.list\("stock_items"\), \[\]\]\)/);
});
