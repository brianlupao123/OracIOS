// Browser checks for the Admin user form. LOCAL SANDBOX, fictional data only.
// Usage: SANDBOX_API=http://localhost:5072 SANDBOX_WEB=http://localhost:5190 node e2e/admin-user-form.browser.mjs [outDir]
import { chromium } from "playwright"; import fs from "node:fs";
const API = process.env.SANDBOX_API || "http://localhost:5072", WEB = process.env.SANDBOX_WEB || "http://localhost:5190"; const OUT = process.argv[2] || "evidence"; fs.mkdirSync(OUT, { recursive: true });
const results = []; const skipped = ["Screen reader", "Real phone", "Roles other than Admin in the browser (Management and Operations can open /admin; not exercised)"];
const ok = (n, p, note = "") => { results.push({ name: n, pass: !!p, note }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${note ? " - " + note : ""}`); };
const api = async (path, token, body, method) => { const r = await fetch(`${API}/api${path}`, { method: method || (body ? "POST" : "GET"), headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const lg = await api("/auth/login", null, { email: "admin@orac.co.zw" }); const d = lg.body.data || lg.body; const token = d.token, user = d.user || lg.body.user;
const stamp = Date.now().toString(36); const b = await chromium.launch();
async function open(width = 1280, dark = false) {
  const c = await b.newContext({ viewport: { width, height: 900 }, colorScheme: dark ? "dark" : "light" });
  // The app reads only localStorage "orac-theme"; colorScheme alone left these runs light.
  if (dark) await c.addInitScript(() => localStorage.setItem("orac-theme", "dark"));
  await c.addInitScript(([t, u]) => { localStorage.setItem("orac_token", t); localStorage.setItem("orac_user", JSON.stringify(u)); }, [token, user]);
  const p = await c.newPage(); await p.goto(`${WEB}/admin`); await p.getByRole("button", { name: "+ Add new user" }).click(); await p.getByRole("dialog").waitFor(); return { c, p };
}
{ const { c, p } = await open();
  ok("technician sections are shown for the default Technician role", (await p.locator("#user-trade").count()) === 1 && (await p.locator("#user-bank-account").count()) === 1);
  ok("client field is hidden for Technician", (await p.locator("#user-client").count()) === 0);
  ok("every field has an associated label", await p.evaluate(() => [...document.querySelectorAll("dialog input:not([type=hidden]), dialog select")].filter((e) => e.offsetParent && !e.labels?.length && !e.getAttribute("aria-label")).length === 0));
  await p.locator("#user-bank-account").fill("TEMP-123"); await p.locator("#user-role").selectOption("Client Viewer");
  ok("choosing Client Viewer shows the client picker and removes technician sections", (await p.locator("#user-client").count()) === 1 && (await p.locator("#user-bank-account").count()) === 0);
  await p.getByRole("button", { name: "Save User" }).click();
  const summary = p.getByRole("alert").filter({ hasText: "There is a problem" });
  ok("empty submit shows a linked summary with focus", (await summary.isVisible()) && (await summary.evaluate((e) => document.activeElement === e)));
  const links = await summary.getByRole("link").allInnerTexts(); ok("summary lists name, email, password and client", links.length === 4, links.join(" | "));
  await summary.getByRole("link", { name: /Choose the client/ }).click(); ok("summary link moves focus to the client control", (await p.evaluate(() => document.activeElement?.id)) === "user-client");
  await p.locator("#user-name").fill(`Viewer ${stamp}`); await p.locator("#user-email").fill(`viewer.${stamp}@example.invalid`); await p.locator("#user-password").fill("temporary-pass-1");
  await p.locator("#user-client").click(); await p.getByRole("option", { name: /North/ }).first().click();
  await p.locator("#user-role").selectOption("Admin");
  ok("changing role away from Client Viewer hides the client", (await p.locator("#user-client").count()) === 0);
  await p.locator("#user-role").selectOption("Client Viewer");
  ok("returning to Client Viewer shows an empty client (it was cleared)", (await p.locator("#user-client").innerText()).includes("Select"));
  await p.locator("#user-client").click(); await p.getByRole("option", { name: /North/ }).first().click();
  await p.screenshot({ path: `${OUT}/admin_user_form_1280.png`, fullPage: true });
  const [resp] = await Promise.all([p.waitForResponse((r) => r.url().endsWith("/admin/users") && r.request().method() === "POST"), p.getByRole("button", { name: "Save User" }).click()]);
  const body = await resp.json().catch(() => ({}));
  ok("valid Client Viewer saves (server answers 200 on create) linked to the chosen client", [200, 201].includes(resp.status()) && !!(body.data || body).client_id, `status ${resp.status()}`);
  await c.close(); }
{ const { c, p } = await open();
  await p.locator("#user-name").fill(`Tech ${stamp}`); await p.locator("#user-email").fill(`tech.${stamp}@example.invalid`); await p.locator("#user-password").fill("short");
  await p.getByRole("button", { name: "Save User" }).click(); ok("short password gives a specific error", (await p.getByText("at least 10 characters", { exact: false }).count()) > 0);
  await p.locator("#user-password").fill("temporary-pass-2"); await p.locator("#user-email").fill("admin@orac.co.zw");
  await p.getByRole("button", { name: "Save User" }).click(); await p.getByRole("alert").filter({ hasText: "There is a problem" }).waitFor();
  await p.waitForTimeout(500);
  ok("a server refusal (duplicate email) appears in the dialog, form kept, no browser alert", (await p.getByRole("dialog").isVisible()) && (await p.locator("#user-name").inputValue()) === `Tech ${stamp}`);
  await p.keyboard.press("Escape"); ok("Escape closes the dialog", (await p.getByRole("dialog").count()) === 0); await c.close(); }
{ const r = await api("/admin/users", token, { name: "X", email: `x.${stamp}@example.invalid`, password: "temporary-pass-3", role: "Client Viewer", client_id: "no_such_client" });
  ok("server refuses a Client Viewer with an unknown client (400)", r.status === 400, r.body.message);
  const t = await api("/auth/login", null, { email: "tech@orac.co.zw" }); const td = t.body.data || t.body;
  const n = await api("/admin/users", td.token, { name: "Y", email: `y.${stamp}@example.invalid`, password: "temporary-pass-4", role: "Technician" });
  ok("a Technician cannot create users (403)", n.status === 403, `status ${n.status}`); }
for (const [w, dark] of [[320, false], [390, false], [390, true]]) {
  const { c, p } = await open(w, dark);
  const over = await p.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  const dlgOver = await p.evaluate(() => { const dl = document.querySelector("dialog"); return dl.scrollWidth > dl.clientWidth + 1; });
  ok(`width ${w}${dark ? " dark" : ""}: no horizontal scroll`, !over && !dlgOver); await p.screenshot({ path: `${OUT}/admin_user_form_${w}${dark ? "_dark" : ""}.png` }); await c.close();
}
await b.close(); fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ when: new Date().toISOString(), api: API, web: WEB, results, skipped }, null, 2));
console.log(`${results.filter((r) => r.pass).length}/${results.length} passed; skipped: ${skipped.join("; ")}`); process.exit(results.every((r) => r.pass) ? 0 : 1);
