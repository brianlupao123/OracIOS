// Batch 5.4 regression scan. LOCAL SANDBOX, fictional data. For each route (as the given role): list
// input/select/textarea with no label, aria-label, aria-labelledby or title, on load and after clicking every
// non-destructive button (header included). Hidden forms are included (no visibility filter).
// Usage: SANDBOX_API=... SANDBOX_WEB=... node e2e/unlabelled-controls.browser.mjs [outDir] [email]
import { chromium } from "playwright"; import fs from "node:fs";
const API = process.env.SANDBOX_API || "http://localhost:5072", WEB = process.env.SANDBOX_WEB || "http://localhost:5190";
const OUT = process.argv[2] || "evidence"; const EMAIL = process.argv[3] || "admin@orac.co.zw"; fs.mkdirSync(OUT, { recursive: true });
const ROUTES = (process.env.ROUTES || "/,/portal,/admin,/quotations,/finance,/surveys,/service-requests,/job-cards,/worksheets,/timesheets,/monthly-worksheets,/daily-timesheets,/contractor-logs,/contracts,/inventory,/procurement,/fleet,/hse,/artisans,/internal-requests,/telemetry,/feedback,/imports,/reports,/documents,/timesheet-workflow").split(",");
const SKIP = /delete|remove|archive|approve|reject|void|reverse|submit|save|send|confirm|sign out|logout|reset|disable|enable|deactivate|issue|post|export|download|print|import|upload|record/i;
const r = await fetch(`${API}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: EMAIL }) }); const j = await r.json(); const d = j.data || j;
const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.addInitScript(([t, u]) => { localStorage.setItem("orac_token", t); localStorage.setItem("orac_user", JSON.stringify(u)); }, [d.token, d.user || j.user]);
const p = await ctx.newPage(); const found = new Map();
const scan = (where) => p.evaluate(() => [...document.querySelectorAll("input,select,textarea")].filter((e) => e.type !== "hidden" && !e.labels?.length && !e.getAttribute("aria-label") && !e.getAttribute("aria-labelledby") && !e.title).map((e) => e.outerHTML.slice(0, 160)))
  .then((list) => list.forEach((h) => { if (!found.has(h)) found.set(h, where); }));
for (const route of ROUTES) {
  await p.goto(`${WEB}${route}`); await p.waitForLoadState("networkidle").catch(() => {}); await scan(`${route} (on load)`);
  const names = await p.locator("button:visible").evaluateAll((els) => els.map((e) => (e.getAttribute("aria-label") || e.textContent || "").trim()).filter(Boolean));
  for (const n of [...new Set(names)]) {
    if (SKIP.test(n) || n.length > 60) continue;
    await p.goto(`${WEB}${route}`); await p.waitForLoadState("networkidle").catch(() => {});
    const btn = p.locator("button:visible", { hasText: n }).first(); if (!(await btn.count())) continue;
    await btn.click({ timeout: 2000 }).catch(() => {}); await p.waitForTimeout(250); await scan(`${route} after "${n}"`);
  }
}
await b.close();
const list = [...found].map(([html, where]) => ({ where, html }));
fs.writeFileSync(`${OUT}/unlabelled_controls.json`, JSON.stringify({ when: new Date().toISOString(), email: EMAIL, routes: ROUTES, unlabelled: list }, null, 1));
list.forEach((x) => console.log(`UNLABELLED  ${x.where}: ${x.html}`)); console.log(`${list.length} unlabelled control(s) across ${ROUTES.length} routes`); process.exit(list.length ? 1 : 0);
