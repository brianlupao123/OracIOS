import assert from "node:assert/strict";
import test from "node:test";
import fs, { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const require_ = createRequire(import.meta.url);

async function compileModule(name, source) {
  const { buildSync } = require_("esbuild");
  const baseDir = fileURLToPath(new URL("..", import.meta.url));
  const dir = fs.mkdtempSync(path.join(baseDir, ".orac-ssr-oo-"));
  const entry = path.join(dir, `${name}.jsx`);
  fs.writeFileSync(entry, source);
  const out = path.join(dir, `${name}.mjs`);
  try {
    buildSync({
      entryPoints: [entry],
      outfile: out,
      bundle: true,
      format: "esm",
      platform: "node",
      jsx: "automatic",
      external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"],
      absWorkingDir: baseDir,
      logLevel: "silent",
      define: { "import.meta.env": JSON.stringify({ PROD: false, VITE_API_BASE_URL: "/api" }) }
    });
    return await import(pathToFileURL(out).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("FinanceOpenOrdersPanel uses DataTable, shared UI primitives, and server read model endpoints", () => {
  const panel = read("src/components/FinanceOpenOrdersPanel.jsx");
  assert.match(panel, /financeOpenOrders\.list/);
  assert.match(panel, /operationalData\.exportPastelReviewOpenOrders/);
  assert.match(panel, /<DataTable/);
  assert.match(panel, /<StatusBadge/);
  assert.match(panel, /Reconciliation required/);
  assert.match(panel, /Excluded from Issued Totals/);
  assert.match(panel, /Internal fulfillment/);
  assert.match(panel, /CustomerDeliveryPanel order=\{selectedOrder\} user=\{user\}/);
  assert.doesNotMatch(panel, /Missing workflow recorded for Wave 2|Missing Workflows Recorded for Wave 2/);
  assert.doesNotMatch(panel, /<button\b|<input\b|<select\b/);
});

test("FinanceCommercialPage mounts FinanceOpenOrdersPanel without breaking Finance scope contract", () => {
  const page = read("src/pages/FinanceCommercialPage.jsx");
  assert.match(page, /import FinanceOpenOrdersPanel from "\.\.\/components\/FinanceOpenOrdersPanel\.jsx"/);
  assert.match(page, /<FinanceOpenOrdersPanel user=\{user\} refreshKey=\{openOrdersRefreshKey\} \/>/);
});

test("StatusBadge renders Open Orders billing, evidence, and reconciliation labels cleanly via React SSR", async () => {
  const statusBadgePath = path.resolve(fileURLToPath(new URL("../src/components/StatusBadge.jsx", import.meta.url)));
  const mod = await compileModule("statusBadgeOpenOrders", `
    import React from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import StatusBadge from ${JSON.stringify(statusBadgePath)};
    export const html = [
      "partially_billed",
      "fully_billed",
      "reconciliation_required",
      "missing_delivery_evidence",
      "partial_evidence",
      "overlap_blocked",
      "unallocated",
      "allocated"
    ].map((s) => renderToStaticMarkup(<StatusBadge status={s} />)).join("|");
  `);
  assert.match(mod.html, /Partially Billed/);
  assert.match(mod.html, /Fully Billed/);
  assert.match(mod.html, /Reconciliation Required/);
  assert.match(mod.html, /Delivery Evidence Missing/);
  assert.match(mod.html, /Overlap Blocked/);
  assert.match(mod.html, /Unallocated/);
});

test("API client exposes typed Open Orders read and review CSV export methods", async () => {
  const clientPath = path.resolve(fileURLToPath(new URL("../src/api/client.js", import.meta.url)));
  const mod = await compileModule("clientOpenOrders", `
    export { financeOpenOrders, operationalData } from ${JSON.stringify(clientPath)};
  `);
  assert.equal(typeof mod.financeOpenOrders.list, "function");
  assert.equal(typeof mod.operationalData.exportPastelReviewOpenOrders, "function");
});
