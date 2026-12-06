// Batch 5.2 modal audit. LOCAL SANDBOX, fictional data. Clicks every non-destructive button in <main> on each
// route (as Admin), and for every dialog that opens checks: role dialog + accessible name, native top-layer modal
// (background inert), focus inside, Escape closes, focus returns to the trigger.
// Usage: SANDBOX_API=http://localhost:5072 SANDBOX_WEB=http://localhost:5190 node e2e/modal-audit.browser.mjs [outDir] [email]
import { chromium } from "playwright"; import fs from "node:fs";
const API = process.env.SANDBOX_API || "http://localhost:5072", WEB = process.env.SANDBOX_WEB || "http://localhost:5190";
const OUT = process.argv[2] || "evidence"; const EMAIL = process.argv[3] || "admin@orac.co.zw"; fs.mkdirSync(OUT, { recursive: true });
const ROUTES = (process.env.ROUTES || "/admin,/artisans,/contractor-logs,/daily-timesheets,/finance,/fleet,/hse,/inventory,/procurement,/feedback,/surveys,/telemetry,/worksheets,/timesheets,/monthly-worksheets,/job-cards,/service-requests,/quotations,/contracts,/timesheet-workflow,/attendance").split(",");
// Never click anything that could change data or leave the page.
const SKIP = /delete|remove|archive|approve|reject|void|reverse|submit|save|send|confirm|sign|post|issue|reset|logout|sign out|export|download|print|import|upload|refresh|retry|clear|cancel|close|theme|menu|notification|next|previous|collapse|expand|sidebar|filter|sort|lock|unlock|finali|generate|create schedule|record|mark/i;
const r = await fetch(`${API}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: EMAIL }) }); const j = await r.json(); const d = j.data || j;
const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.addInitScript(([t, u]) => { localStorage.setItem("orac_token", t); localStorage.setItem("orac_user", JSON.stringify(u)); }, [d.token, d.user || j.user]);
const page = await ctx.newPage(); const audits = []; const seen = new Set();
for (const route of ROUTES) {
  await page.goto(`${WEB}${route}`); await page.waitForLoadState("networkidle").catch(() => {});
  const names = await page.locator("main button:visible").evaluateAll((els) => els.map((e) => (e.getAttribute("aria-label") || e.textContent || "").trim()).filter(Boolean));
  for (const name of [...new Set(names)]) {
    if (SKIP.test(name) || name.length > 60) continue;
    await page.goto(`${WEB}${route}`); await page.waitForLoadState("networkidle").catch(() => {});
    const btn = page.locator("main button:visible", { hasText: name }).first();
    if (!(await btn.count())) continue;
    await btn.focus().catch(() => {}); await btn.click({ timeout: 3000 }).catch(() => {});
    const dlg = page.locator("dialog[open], [role=dialog], div.fixed.inset-0.z-50").last();
    if (!(await dlg.isVisible().catch(() => false))) continue;
    const info = await dlg.evaluate((el) => {
      const lab = el.getAttribute("aria-labelledby"); const nameText = lab ? document.getElementById(lab)?.textContent?.trim() : el.getAttribute("aria-label");
      return { tag: el.tagName.toLowerCase(), role: el.getAttribute("role") || (el.tagName === "DIALOG" ? "dialog" : ""), name: nameText || "", modal: el.matches(":modal"), focusInside: el.contains(document.activeElement) };
    });
    const key = `${route}|${info.name}`; if (seen.has(key)) { await page.keyboard.press("Escape"); continue; } seen.add(key);
    await page.keyboard.press("Escape"); await page.waitForTimeout(150);
    const closed = !(await page.locator("dialog[open], [role=dialog], div.fixed.inset-0.z-50").count());
    const returned = await btn.evaluate((el) => document.activeElement === el).catch(() => false);
    const a = { route, trigger: name, ...info, escapeCloses: closed, focusReturns: returned };
    a.pass = a.role === "dialog" && !!a.name && a.modal && a.focusInside && a.escapeCloses && a.focusReturns;
    audits.push(a); console.log(`${a.pass ? "PASS" : "FAIL"}  ${route} "${name}" -> ${info.name} ${a.pass ? "" : JSON.stringify(a)}`);
  }
}
await b.close();
fs.writeFileSync(`${OUT}/modal_audit.json`, JSON.stringify({ when: new Date().toISOString(), email: EMAIL, audits, skipped: ["Screen reader", "Real phone", "Safari/Firefox (top-layer dialog support differs in old versions)"] }, null, 1));
console.log(`${audits.filter((a) => a.pass).length}/${audits.length} dialogs pass`); process.exit(audits.every((a) => a.pass) ? 0 : 1);
