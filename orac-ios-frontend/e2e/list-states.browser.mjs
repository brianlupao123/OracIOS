// Batch 4.4 (B4f) browser check: list load failure shows a retry (not "empty"); retry recovers. LOCAL SANDBOX.
// The failure is simulated in the browser (request routing), so no server data is touched.
import { chromium } from "playwright"; import fs from "node:fs";
const API = process.env.SANDBOX_API || "http://localhost:5072", WEB = process.env.SANDBOX_WEB || "http://localhost:5190";
const OUT = process.argv[2] || "evidence"; fs.mkdirSync(OUT, { recursive: true });
const results = []; const ok = (n, p, note = "") => { results.push({ name: n, pass: !!p, note }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${note ? " - " + note : ""}`); };
const r = await fetch(`${API}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "admin@orac.co.zw" }) }); const j = await r.json(); const d = j.data || j;
const b = await chromium.launch();
for (const [path, api, label, empty] of [["/daily-timesheets", "/api/daily_timesheets", "Daily time sheets", "No daily time sheets yet."], ["/contractor-logs", "/api/contractor_log_sheets", "Contractor log sheets", "No contractor log sheets yet."]]) {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(([t, u]) => { localStorage.setItem("orac_token", t); localStorage.setItem("orac_user", JSON.stringify(u)); }, [d.token, d.user || j.user]);
  let fail = true; await ctx.route(`**${api}`, (route) => (fail ? route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ success: false, message: "Service unavailable (simulated)" }) }) : route.continue()));
  const p = await ctx.newPage(); await p.goto(`${WEB}${path}`); await p.waitForLoadState("networkidle").catch(() => {});
  ok(`${path}: failed load says it could not be loaded and offers Try again`, (await p.getByText(`${label} could not be loaded`).count()) > 0 && (await p.getByRole("button", { name: "Try again" }).count()) === 1);
  ok(`${path}: failed load is not presented as an empty list`, (await p.getByText(empty).count()) === 0);
  await p.screenshot({ path: `${OUT}/${path.slice(1)}_failure_1280.png` });
  fail = false; await p.getByRole("button", { name: "Try again" }).click(); await p.waitForLoadState("networkidle").catch(() => {}); await p.waitForTimeout(300);
  ok(`${path}: Try again recovers once the service answers`, (await p.getByText(`${label} could not be loaded`).count()) === 0);
  await ctx.close();
}
await b.close(); fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ when: new Date().toISOString(), results, skipped: ["Screen reader", "Real phone"] }, null, 2));
console.log(`${results.filter((x) => x.pass).length}/${results.length} passed`); process.exit(results.every((x) => x.pass) ? 0 : 1);
