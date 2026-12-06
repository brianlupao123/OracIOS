// Browser checks for B3b (Admin client/entity forms), B3c (register label), B4e (trades modal), B5b (procurement
// reason dialog). LOCAL SANDBOX, fictional data only.
// Usage: SANDBOX_API=http://localhost:5072 SANDBOX_WEB=http://localhost:5190 node e2e/dialogs-and-admin-forms.browser.mjs [outDir]
import { chromium } from "playwright"; import fs from "node:fs";
const API = process.env.SANDBOX_API || "http://localhost:5072", WEB = process.env.SANDBOX_WEB || "http://localhost:5190";
const OUT = process.argv[2] || "evidence"; fs.mkdirSync(OUT, { recursive: true });
const results = []; const skipped = ["Screen reader", "Real phone", "Safari/Firefox", "PO rejection and receipt reversal in the browser (needs issued invoices/POs; covered by source tests)", "Outbox removal (needs an offline-queued Timesheet)"];
const ok = (n, p, note = "") => { results.push({ name: n, pass: !!p, note }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${note ? " - " + note : ""}`); };
const api = async (path, token, body) => { const r = await fetch(`${API}/api${path}`, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const login = async (email) => { const r = await api("/auth/login", null, { email }); const d = r.body.data || r.body; return { token: d.token, user: d.user || r.body.user }; };
const b = await chromium.launch();
async function open(email, path, { width = 1280, height = 900, dark = false } = {}) {
  const { token, user } = await login(email);
  const ctx = await b.newContext({ viewport: { width, height }, colorScheme: dark ? "dark" : "light" });
  await ctx.addInitScript(([t, u, d]) => { localStorage.setItem("orac_token", t); localStorage.setItem("orac_user", JSON.stringify(u)); if (d) localStorage.setItem("orac-theme", "dark"); }, [token, user, dark]);
  const page = await ctx.newPage(); await page.goto(`${WEB}${path}`); await page.waitForLoadState("networkidle").catch(() => {}); return { ctx, page, token };
}
const active = (page) => page.evaluate(() => document.activeElement?.id || document.activeElement?.getAttribute("role") || document.activeElement?.tagName);
const noHScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

// --- B3b: equipment tag form
{ const { ctx, page } = await open("admin@orac.co.zw", "/admin");
  await page.getByRole("tab", { name: "Entity management" }).click();
  await page.getByRole("button", { name: "Equipment Tags" }).click();
  await page.getByRole("button", { name: "+ Add new" }).click();
  const dlg = page.getByRole("dialog", { name: "New Equipment Tag" }); await dlg.waitFor();
  await dlg.getByRole("button", { name: "Save" }).click();
  const summary = dlg.getByRole("alert").filter({ hasText: "There is a problem" });
  ok("entity form: empty save shows a linked summary inside the dialog and focuses it", (await summary.isVisible()) && (await summary.evaluate((e) => e === document.activeElement)));
  ok("entity form: one specific message per missing field (parent, tag code, name)", (await summary.getByRole("link").count()) === 3 && (await summary.getByText("Enter the tag code").count()) === 1);
  await summary.getByRole("link", { name: "Enter the tag code" }).click();
  ok("entity form: summary link moves focus to its field", (await active(page)) === "entity-equipment_tags-tag_code");
  ok("entity form: no native browser validation bubble (form is noValidate)", await dlg.locator("form").evaluate((f) => f.noValidate));
  await page.locator("#entity-equipment_tags-parent").click(); await page.getByRole("option", { name: /Cyclone Cluster/ }).first().click();
  await page.locator("#entity-equipment_tags-tag_code").fill("  eq-tag-smc-0102 "); await page.locator("#entity-equipment_tags-equipment_name").fill("Fictional duplicate pump");
  await dlg.getByRole("button", { name: "Save" }).click(); await page.waitForTimeout(600);
  const tagErr = await page.locator("#entity-equipment_tags-tag_code-error").textContent().catch(() => "");
  ok("entity form: duplicate tag code (server 409, case/space-insensitive) is shown on the Tag Code field", /already used/.test(tagErr || ""), (tagErr || "").slice(0, 90));
  ok("entity form: dialog stays open and keeps the typed values after the refusal",
    (await dlg.isVisible()) && (await page.locator("#entity-equipment_tags-equipment_name").inputValue()) === "Fictional duplicate pump");
  await page.screenshot({ path: `${OUT}/entity_duplicate_tag_1280.png` });
  await page.locator("#entity-equipment_tags-tag_code").fill(`EQ-TAG-DEMO-${Date.now().toString().slice(-6)}`); await dlg.getByRole("button", { name: "Save" }).click();
  await dlg.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  ok("entity form: a unique code saves and closes the dialog", !(await dlg.isVisible().catch(() => false)));
  await ctx.close(); }

for (const v of [{ width: 390, height: 844 }, { width: 390, height: 844, dark: true }, { width: 320, height: 640 }]) {
  const { ctx, page } = await open("admin@orac.co.zw", "/admin", v);
  await page.getByRole("tab", { name: "Entity management" }).click().catch(() => {});
  await page.getByRole("button", { name: "Equipment Tags" }).click(); await page.getByRole("button", { name: "+ Add new" }).click();
  const dlg = page.getByRole("dialog"); await dlg.waitFor(); await dlg.getByRole("button", { name: "Save" }).click();
  const small = await dlg.locator("input:visible").evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height < 44).length);
  ok(`width ${v.width}${v.dark ? " dark" : ""}: entity dialog has no horizontal scroll and inputs are at least 44px`, (await noHScroll(page)) && small === 0, `${small} small`);
  await page.screenshot({ path: `${OUT}/entity_form_${v.width}${v.dark ? "_dark" : ""}.png` }); await ctx.close();
}

// --- B3b: client form
{ const { ctx, page } = await open("admin@orac.co.zw", "/admin");
  await page.getByRole("tab", { name: "Client directory" }).click(); await page.getByRole("button", { name: /Register Client/ }).click();
  const dlg = page.getByRole("dialog", { name: "Register Client" }); await dlg.waitFor();
  await page.locator("#client-email").fill("not-an-email"); await dlg.getByRole("button", { name: "Save Client" }).click();
  const s = dlg.getByRole("alert").filter({ hasText: "There is a problem" });
  ok("client form: missing name and bad email each get a linked message", (await s.getByRole("link").count()) === 2);
  await page.locator("#client-name").fill("x"); ok("client form: typing clears only that field's error", (await page.locator("#client-name-error").count()) === 0 && (await page.locator("#client-email-error").count()) === 1);
  await page.keyboard.press("Escape"); ok("client form: Escape closes the dialog", !(await dlg.isVisible().catch(() => false)));
  ok("client form: focus returns to the Register Client button", /Register Client/.test(await page.evaluate(() => document.activeElement?.textContent || "")));
  await ctx.close(); }

// --- B4e: trades modal
{ const { ctx, page } = await open("admin@orac.co.zw", "/admin");
  await page.getByRole("button", { name: "Manage Trades & Rates" }).click();
  const dlg = page.getByRole("dialog", { name: /Trade & Skill Categories/ }); await dlg.waitFor();
  ok("trades: the modal says rates are saved on this device only", (await dlg.getByText("Saved on this device only").count()) === 1);
  await dlg.getByRole("button", { name: "Reset Defaults" }).click();
  const conf = page.getByRole("dialog", { name: "Reset trade rates" });
  ok("trades: reset asks in the page (no browser confirm box)", await conf.isVisible());
  await page.keyboard.press("Escape"); await page.waitForTimeout(150);
  ok("trades: Escape cancels the reset and keeps the trades dialog open", !(await conf.isVisible().catch(() => false)) && (await dlg.isVisible()));
  await ctx.close(); }

// --- B3c: worksheet register label
{ const { ctx, page } = await open("admin@orac.co.zw", "/monthly-worksheets");
  const btn = page.getByRole("button", { name: "Generate Monthly Worksheet from Daily Timesheets" });
  if (await btn.count()) { await btn.click(); await page.locator("#register-manual-name").waitFor({ timeout: 5000 }).catch(() => {}); }
  const lab = await page.locator("#register-manual-name").evaluate((e) => ({ label: e.labels?.[0]?.textContent, desc: document.getElementById(e.getAttribute("aria-describedby"))?.textContent })).catch(() => null);
  ok("register: name-only entry has a persistent label and a described hint", !!lab && /Add employee by name/.test(lab.label || "") && /by name only/.test(lab.desc || ""), lab ? "" : "form not reachable as Admin in the sandbox");
  await ctx.close(); }

// --- B5b: procurement approve/reject reason dialog
{ const req = await login("procurement@orac.co.zw");
  const mk = await api("/procurement/requests", req.token, { department: "Stores", priority: "LOW", justification: "Fictional browser test", required_by_date: "2027-01-31", items: [{ item_name: "Fictional gasket", category: "Spares", quantity: 2, unit_of_measure: "each", estimated_unit_cost: 3 }] });
  const prRec = mk.body.data || mk.body; const prId = prRec.id;
  const { ctx, page, token } = await open("admin@orac.co.zw", "/procurement");
  await page.getByRole("tab", { name: "Procurement Requests" }).click().catch(() => {});
  const row = page.locator("tr", { hasText: prRec.pr_number || prId }).first(); await row.waitFor({ timeout: 5000 }).catch(() => {});
  if (!prId || !(await row.count())) ok("procurement: test request visible", false, `create status ${mk.status}`);
  else {
    await row.getByRole("button", { name: "Reject" }).click();
    const dlg = page.getByRole("dialog", { name: "Reject procurement request" }); await dlg.waitFor();
    ok("procurement: reason field is focused when the dialog opens", (await page.evaluate(() => document.activeElement?.tagName)) === "TEXTAREA");
    await dlg.getByRole("button", { name: "Reject request" }).click();
    ok("procurement: rejecting without a reason shows a linked error", (await dlg.getByRole("link", { name: "Enter a reason for rejecting" }).count()) === 1);
    await dlg.getByRole("button", { name: "Cancel" }).click(); await page.waitForTimeout(400);
    const after = await api("/procurement/requests", token); const pr = (after.body.data || after.body).find((x) => x.id === prId);
    ok("procurement: Cancel leaves the request untouched (the old prompt fell through to the action)", pr?.status === "PENDING_APPROVAL", pr?.status);
    await row.getByRole("button", { name: "Reject" }).click(); await dlg.waitFor();
    await dlg.locator("textarea").fill("Fictional: duplicate of an earlier request"); await dlg.getByRole("button", { name: "Reject request" }).click(); await page.waitForTimeout(800);
    const fin = await api("/procurement/requests", token); const pr2 = (fin.body.data || fin.body).find((x) => x.id === prId);
    ok("procurement: rejecting with a reason reaches the server unchanged", pr2?.status === "REJECTED", pr2?.status);
    await page.screenshot({ path: `${OUT}/procurement_reject_1280.png` });
  }
  await ctx.close(); }

await b.close();
fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ when: new Date().toISOString(), api: API, web: WEB, results, skipped }, null, 2));
console.log(`${results.filter((r) => r.pass).length}/${results.length} passed; skipped: ${skipped.join("; ")}`); process.exit(results.every((r) => r.pass) ? 0 : 1);
