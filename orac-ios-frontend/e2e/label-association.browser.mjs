// Browser check: every control on the operational pages has an accessible name, and clicking a label focuses its control.
// LOCAL SANDBOX, fictional data only. Usage: SANDBOX_API=... SANDBOX_WEB=... node e2e/label-association.browser.mjs [outDir]
import { chromium } from "playwright"; import fs from "node:fs";
const API = process.env.SANDBOX_API || "http://localhost:5072", WEB = process.env.SANDBOX_WEB || "http://localhost:5190"; const OUT = process.argv[2] || "evidence"; fs.mkdirSync(OUT, { recursive: true });
const results = []; const ok = (n, p, note = "") => { results.push({ name: n, pass: !!p, note }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${note ? " - " + note : ""}`); };
const lg = await (await fetch(`${API}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "admin@orac.co.zw" }) })).json(); const d = lg.data || lg;
const b = await chromium.launch();
const unnamed = () => [...document.querySelectorAll("input:not([type=hidden]):not([type=file]), select, textarea")].filter((e) => !e.labels?.length && !e.getAttribute("aria-label") && !e.getAttribute("aria-labelledby")).map((e) => `${e.tagName.toLowerCase()} ${e.name || e.placeholder || ""}`);
const SKIP = /delete|remove|cancel|sign out|log ?out|approve|reject|close|discard|void|reverse|orac guide/i;
async function ctx() { const c = await b.newContext({ viewport: { width: 1280, height: 900 } }); await c.addInitScript(([t, u]) => { localStorage.setItem("orac_token", t); localStorage.setItem("orac_user", JSON.stringify(u)); }, [d.token, d.user]); return c; }
for (const route of ["/inventory", "/procurement", "/fleet", "/hse", "/artisans"]) {
  const c = await ctx(); const p = await c.newPage(); await p.goto(WEB + route); await p.waitForTimeout(2000);
  const bad = new Set(); const clicked = new Set(); let most = 0;
  for (let round = 0; round < 2; round++) {
    const els = await p.locator("main button, main [role=tab]").all();
    for (const el of els) { const t = (await el.innerText({ timeout: 800 }).catch(() => "")).trim(); if (!t || t.length > 45 || clicked.has(t) || SKIP.test(t)) continue; clicked.add(t); try { await el.click({ timeout: 1200 }); await p.waitForTimeout(250); } catch {} for (const x of await p.evaluate(unnamed)) bad.add(x); most = Math.max(most, await p.evaluate(() => document.querySelectorAll("input,select,textarea").length)); await p.keyboard.press("Escape").catch(() => {}); }
  }
  ok(`${route}: no control without an accessible name (${clicked.size} buttons opened, up to ${most} controls on screen)`, bad.size === 0 && most > 0, [...bad].join("; "));
  await c.close();
}
{ const c = await ctx(); const p = await c.newPage(); await p.goto(WEB + "/inventory"); await p.waitForTimeout(1500);
  await p.getByRole("button", { name: /movement/i }).first().click(); await p.waitForTimeout(300);
  await p.locator('label[for="inv-quantity"]').click(); ok("clicking the Quantity label focuses the quantity field", (await p.evaluate(() => document.activeElement?.id)) === "inv-quantity");
  ok("a field is reachable by its label text", (await p.getByLabel("Reason", { exact: true }).count()) === 1);
  await c.close(); }
await b.close(); fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ when: new Date().toISOString(), api: API, web: WEB, results }, null, 2));
console.log(`${results.filter((r) => r.pass).length}/${results.length} passed`); process.exit(results.every((r) => r.pass) ? 0 : 1);
