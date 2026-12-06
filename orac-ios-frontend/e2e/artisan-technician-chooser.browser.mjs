// Batch 4.2 (B4g) browser checks. LOCAL SANDBOX, fictional data. 403/failure are simulated in the browser only.
import { chromium } from "playwright"; import fs from "node:fs";
const API = process.env.SANDBOX_API || "http://localhost:5072", WEB = process.env.SANDBOX_WEB || "http://localhost:5190";
const OUT = process.argv[2] || "evidence"; fs.mkdirSync(OUT, { recursive: true });
const results = []; const ok = (n, p, note = "") => { results.push({ name: n, pass: !!p, note }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${note ? " - " + note : ""}`); };
const api = async (path, token, body) => { const r = await fetch(`${API}/api${path}`, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const login = async (email) => { const r = await api("/auth/login", null, { email }); const d = r.body.data || r.body; return { token: d.token, user: d.user || r.body.user }; };
const b = await chromium.launch();
async function open(mode) {
  const { token, user } = await login("admin@orac.co.zw"); const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(([t, u]) => { localStorage.setItem("orac_token", t); localStorage.setItem("orac_user", JSON.stringify(u)); }, [token, user]);
  const state = { mode }; await ctx.route("**/api/technician-profiles", (r) => state.mode === "403" ? r.fulfill({ status: 403, contentType: "application/json", body: '{"success":false,"message":"Forbidden"}' }) : state.mode === "fail" ? r.fulfill({ status: 503, contentType: "application/json", body: '{"success":false,"message":"Unavailable (simulated)"}' }) : r.continue());
  const p = await ctx.newPage(); await p.goto(`${WEB}/artisans`); await p.waitForLoadState("networkidle").catch(() => {}); return { ctx, p, state };
}
const QUAL_BTN = /Register|Qualification|Credential/i;
const openQual = async (p) => { await p.getByRole("tab", { name: "Artisan Credentials Vault" }).click().catch(() => {}); await p.locator("main").getByRole("button", { name: QUAL_BTN }).first().click(); await p.getByRole("dialog").waitFor(); };
{ const { ctx, p } = await open("ok"); await openQual(p);
  ok("Admin: qualification form shows a searchable Technician picker (no separate name field)", (await p.locator("#artisan-technician-id[aria-haspopup], #artisan-technician-id-2").count()) > 0 && (await p.locator("#artisan-technician-name").count()) === 0);
  await p.locator("#artisan-technician-id-2").click(); const first = p.getByRole("option").first(); const label = await first.textContent(); await first.click();
  const hint = await p.locator("#artisan-technician-id-2-hint").textContent().catch(() => "");
  ok("Admin: choosing a Technician records ID and name together", /^Recorded as /.test(hint || ""), `${label} -> ${hint}`);
    await p.screenshot({ path: `${OUT}/artisan_qualification_picker_1280.png` }); await ctx.close(); }
{ const { ctx, p } = await open("403"); await openQual(p);
  ok("role without list access: typed ID and name stay, with the reason", (await p.locator("input#artisan-technician-id-2").count()) === 1 && (await p.locator("#artisan-technician-name").count()) === 1 && /not available to your role/.test(await p.locator("#artisan-technician-id-2-hint").textContent()));
  await ctx.close(); }
{ const { ctx, p, state } = await open("fail"); await openQual(p);
  await p.locator("#artisan-technician-id-2").fill("typed-demo-id"); await p.locator("#artisan-technician-name").fill("Typed Demo Name");
  ok("list failure: Try again is offered", (await p.getByRole("button", { name: "Try again" }).count()) === 1);
  state.mode = "fail"; await p.getByRole("button", { name: "Try again" }).click(); await p.waitForTimeout(500);
  ok("list failure: retrying keeps what was typed", (await p.locator("#artisan-technician-id-2").inputValue()) === "typed-demo-id" && (await p.locator("#artisan-technician-name").inputValue()) === "Typed Demo Name");
  await ctx.close(); }
// Server rules (SOURCE: artisanController.js). Technician may not create qualifications; Supervisor may.
const payload = (id) => ({ technician_id: id, technician_name: "Fictional Nobody", trade_discipline: "RIGGER", qualification_type: "FIRST_AID", certificate_number: "FICTIONAL-0", issuing_authority: "Fictional Body", issue_date: "2026-01-01", expiry_date: "2027-01-01" });
{ const { token } = await login("tech@orac.co.zw"); const r = await api("/artisans/qualifications", token, payload("u-demo"));
  ok("server refuses qualification records from a Technician account", r.status === 403, `HTTP ${r.status}`); }
{ const { token } = await login("supervisor@orac.co.zw"); const r = await api("/artisans/qualifications", token, payload(`no-such-technician-${Date.now()}`));
  // Recorded as an OBSERVED finding, not a pass/fail of this patch: the server accepts an ID that matches no Technician.
  console.log(`OBSERVED  server accepts a qualification for a Technician ID that does not exist (Supervisor): HTTP ${r.status}`);
  results.push({ name: "OBSERVED finding: server accepts an unknown Technician ID (needs server check, Codex)", pass: true, note: `HTTP ${r.status}`, finding: r.status === 200 || r.status === 201 }); }
await b.close(); fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ when: new Date().toISOString(), results, skipped: ["Screen reader", "Real phone", "HR account (no HR seed user): access gap shown via simulated 403", "Dispatch card picker (PROPOSED follow-up)"] }, null, 2));
console.log(`${results.filter((x) => x.pass).length}/${results.length} passed`); process.exit(results.every((x) => x.pass) ? 0 : 1);
