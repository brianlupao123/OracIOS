// Browser check: a refused stock movement is explained inside the form and takes focus. LOCAL SANDBOX, fictional data.
// Usage: SANDBOX_API=... SANDBOX_WEB=... node e2e/inventory-movement-error.browser.mjs [outDir]
import { chromium } from "playwright"; import fs from "node:fs";
const API = process.env.SANDBOX_API || "http://localhost:5072", WEB = process.env.SANDBOX_WEB || "http://localhost:5190"; const OUT = process.argv[2] || "evidence"; fs.mkdirSync(OUT, { recursive: true });
const results = []; const ok = (n, p, note = "") => { results.push({ name: n, pass: !!p, note }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${note ? " - " + note : ""}`); };
const call = async (path, token, body) => { const r = await fetch(`${API}/api${path}`, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const lg = (await call("/auth/login", null, { email: "admin@orac.co.zw" })).body; const d = lg.data || lg;
const code = `TST-${Date.now().toString(36)}`;
const made = await call("/inventory/stock_items", d.token, { item_code: code, item_name: "Test fastener (fictional)", unit_of_measure: "each", unit_cost: 1, quantity_on_hand: 2, reorder_level: 1 });
ok("sandbox stock item created", [200, 201].includes(made.status), `status ${made.status}`);
const b = await chromium.launch(); const c = await b.newContext({ viewport: { width: 1280, height: 900 } });
await c.addInitScript(([t, u]) => { localStorage.setItem("orac_token", t); localStorage.setItem("orac_user", JSON.stringify(u)); }, [d.token, d.user]);
const p = await c.newPage(); await p.goto(`${WEB}/inventory`); await p.waitForTimeout(1500);
await p.getByRole("button", { name: /movement/i }).first().click();
await p.locator("#inv-item").selectOption({ label: `${code} — Test fastener (fictional)` }); await p.locator("#inv-type").selectOption("out"); await p.locator("#inv-quantity").fill("50"); await p.locator("#inv-reason").fill("Test issue");
await p.locator('[data-evidence="inventory-submit-movement"]').click();
const box = p.locator('[data-evidence="inventory-movement-error"]'); await box.waitFor({ timeout: 5000 });
ok("a refused movement is explained inside the form", await box.isVisible(), (await box.innerText()).replace(/\n/g, " "));
ok("the explanation is an alert and has focus", (await box.getAttribute("role")) === "alert" && (await box.evaluate((e) => document.activeElement === e)));
ok("the typed values are kept", (await p.locator("#inv-quantity").inputValue()) === "50" && (await p.locator("#inv-reason").inputValue()) === "Test issue");
ok("nothing was added to the page-level banner", (await p.locator('main [role="alert"]').count()) === 1);
await p.screenshot({ path: `${OUT}/inventory_movement_error_1280.png`, fullPage: true });
await p.locator("#inv-quantity").fill("1"); await p.locator('[data-evidence="inventory-submit-movement"]').click(); await p.waitForTimeout(1200);
ok("a valid movement then saves and clears the explanation", (await box.count()) === 0 && (await p.locator("#inv-quantity").inputValue()) === "");
await b.close(); fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ when: new Date().toISOString(), api: API, web: WEB, results }, null, 2));
console.log(`${results.filter((r) => r.pass).length}/${results.length} passed`); process.exit(results.every((r) => r.pass) ? 0 : 1);
