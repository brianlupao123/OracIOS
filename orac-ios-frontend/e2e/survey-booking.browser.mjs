// Browser checks for the survey booking form against a LOCAL SANDBOX (fictional data only).
// Usage: SANDBOX_API=http://localhost:5072 SANDBOX_WEB=http://localhost:5190 node e2e/survey-booking.browser.mjs [outDir]
// Needs: sandbox API (NODE_ENV=development, JSON store), vite dev with VITE_ORAC_VIRTUAL_SURVEYS_SUBSYSTEM=enabled.
import { chromium } from "playwright";
import fs from "node:fs";
const API = process.env.SANDBOX_API || "http://localhost:5072";
const WEB = process.env.SANDBOX_WEB || "http://localhost:5190";
const OUT = process.argv[2] || "evidence"; fs.mkdirSync(OUT, { recursive: true });
const results = []; const skipped = ["Screen-reader (NVDA/VoiceOver) pass: not run, no screen reader in this environment", "Real phone: not run"];
const ok = (name, pass, note = "") => { results.push({ name, pass: !!pass, note }); console.log(`${pass ? "PASS" : "FAIL"}  ${name}${note ? " - " + note : ""}`); };
async function login(email) { const r = await fetch(`${API}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) }); const j = await r.json(); const d = j.data || j; return { token: d.token, user: d.user || j.user }; }
const browser = await chromium.launch();
async function open(email, { width = 1280, height = 900, dark = false } = {}) {
  const { token, user } = await login(email);
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: dark ? "dark" : "light" });
  await ctx.addInitScript(([t, u, d]) => { localStorage.setItem("orac_token", t); localStorage.setItem("orac_user", JSON.stringify(u)); if (d) localStorage.setItem("orac-theme", "dark"); }, [token, user, dark]);
  const page = await ctx.newPage(); await page.goto(`${WEB}/surveys`);
  await page.getByRole("tab", { name: /Technical Consultations/ }).click().catch(() => {});
  return { ctx, page };
}
const openModal = async (page) => { await page.getByRole("button", { name: "Book Technical Survey" }).click(); await page.getByRole("dialog").waitFor(); await page.getByText("Loading clients").waitFor({ state: "detached" }).catch(() => {}); };
const pick = async (page, label, text) => { await page.locator({ Client: "#survey-client", Site: "#survey-site", Equipment: "#survey-equipment" }[label]).click(); if (text) await page.getByRole("combobox").fill(text); await page.getByRole("option", { name: new RegExp(text || ".") }).first().click(); };
const future = () => new Date(Date.now() + (5 + Math.floor(Math.random() * 300)) * 864e5 + Math.floor(Math.random() * 1000) * 6e4).toISOString().slice(0, 16); // random slot avoids specialist conflicts between runs

// 1 Admin: empty submit -> error summary, focus, links
{ const { ctx, page } = await open("admin@orac.co.zw"); await openModal(page);
  await page.getByRole("button", { name: /Book Survey Appointment/ }).click();
  const summary = page.getByRole("alert").filter({ hasText: "There is a problem" });
  ok("empty submit shows linked error summary", await summary.isVisible());
  ok("summary receives focus", await summary.evaluate((el) => document.activeElement === el));
  await summary.getByRole("link", { name: "Choose a client." }).click();
  ok("summary link moves focus to the client control", await page.evaluate(() => document.activeElement?.id === "survey-client"));
  ok("each field has a persistent label", (await page.locator("label[for^=survey-]").count()) >= 6);
  // 2 dependent reset
  await pick(page, "Client", "Example North"); await pick(page, "Site", "North Site"); await pick(page, "Equipment", "");
  const before = await page.locator("#survey-equipment").innerText();
  await pick(page, "Client", "Example South");
  ok("changing client clears site and equipment", (await page.locator("#survey-site").innerText()).includes("Select") && (await page.locator("#survey-equipment").innerText()).includes("Select"), `equipment was: ${before.trim().slice(0, 30)}`);
  ok("equipment is disabled until a site is chosen", await page.locator("#survey-equipment").isDisabled());
  // 3 Escape returns focus to the control and keeps the form
  await page.getByLabel("Client engineer name").fill("Training Engineer");
  await page.locator("#survey-site").click(); await page.keyboard.press("Escape");
  ok("Escape closes the picker, returns focus, keeps the dialog open and typed values", (await page.evaluate(() => document.activeElement?.id)) === "survey-site" && await page.getByRole("dialog").isVisible() && (await page.getByLabel("Client engineer name").inputValue()) === "Training Engineer");
  await page.screenshot({ path: `${OUT}/admin_desktop_light.png` });
  // 4 keyboard-only choice
  await page.locator("#survey-site").focus(); await page.keyboard.press("Enter"); await page.keyboard.type("Zvish"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter");
  ok("keyboard-only site selection works", (await page.locator("#survey-site").innerText()).includes("Zvishavane"));
  ok("site without equipment explains why instead of showing a blank list", (await page.locator("#survey-equipment-hint").innerText()).includes("no active equipment"));
  // 5 successful save (client with equipment)
  await pick(page, "Client", "Example North"); await pick(page, "Site", "North Site"); await pick(page, "Equipment", ""); await page.locator("#survey-scheduled-at").fill(future());
  const [resp] = await Promise.all([page.waitForResponse((r) => r.url().endsWith("/surveys/book")), page.getByRole("button", { name: /Book Survey Appointment/ }).click()]);
  const body = await resp.json().catch(() => ({}));
  ok("valid booking saves (201) with names from records", resp.status() === 201 && body.data?.client_name === "Example North Mining", `status ${resp.status()}`);
  await ctx.close(); }

// 6 lookup failure then retry keeps the form
{ const { ctx, page } = await open("admin@orac.co.zw"); let fail = true;
  await page.route("**/api/surveys/booking-options", (route) => fail ? route.fulfill({ status: 500, contentType: "application/json", body: '{"success":false}' }) : route.continue());
  await page.getByRole("button", { name: "Book Technical Survey" }).click(); await page.getByRole("dialog").waitFor();
  await page.getByLabel("Client engineer name").fill("Kept Name");
  ok("lookup failure is explained with Try again", await page.getByText("could not load").isVisible());
  fail = false; await page.getByRole("button", { name: "Try again" }).click(); await page.getByText("could not load").waitFor({ state: "detached" }); await page.waitForFunction(() => !document.getElementById("survey-client")?.disabled);
  ok("retry loads lists and keeps typed values", (await page.getByLabel("Client engineer name").inputValue()) === "Kept Name" && !(await page.locator("#survey-client").isDisabled()));
  await ctx.close(); }

// 7 role visibility / negative access
for (const [email, expectClients] of [["sales@orac.co.zw", null], ["client@orac.co.zw", 1], ["supervisor@orac.co.zw", null]]) {
  const { token } = await login(email); const r = await fetch(`${API}/api/surveys/booking-options`, { headers: { authorization: `Bearer ${token}` } }); const j = await r.json();
  ok(`${email.split("@")[0]}: options endpoint answers ${r.status}`, r.status === 200 && (expectClients === null || j.data.clients.length === expectClients), `${j.data?.clients?.length} client(s)`);
}
{ const { token } = await login("tech@orac.co.zw"); const r = await fetch(`${API}/api/surveys/booking-options`, { headers: { authorization: `Bearer ${token}` } }); ok("Technician is refused (403)", r.status === 403); }
{ const { token } = await login("client@orac.co.zw"); const r = await fetch(`${API}/api/surveys/book`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ client_id: "c_example_south", client_name: "x", equipment_tag_id: "t", equipment_tag_name: "t", mine_site: "s", scheduled_at: new Date(Date.now() + 9e8).toISOString(), client_engineer_name: "A", host_specialist_id: "u", host_specialist_name: "H" }) }); ok("Client Viewer cannot book for another client (403)", r.status === 403, `status ${r.status}`); }

// 8 widths and dark mode: no horizontal scroll, targets >= 44px
for (const [w, dark] of [[320, false], [390, false], [768, false], [1280, true], [390, true]]) {
  const { ctx, page } = await open("admin@orac.co.zw", { width: w, height: 900, dark }); await openModal(page);
  const over = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  const small = await page.evaluate(() => [...document.querySelectorAll("dialog button, dialog input, dialog select")].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 40).length);
  ok(`width ${w}${dark ? " dark" : ""}: no horizontal scroll`, !over); ok(`width ${w}${dark ? " dark" : ""}: controls at least 40px tall`, small === 0, `${small} smaller`);
  await page.screenshot({ path: `${OUT}/admin_${w}_${dark ? "dark" : "light"}.png` }); await ctx.close();
}
await browser.close();
fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ when: new Date().toISOString(), api: API, web: WEB, results, skipped }, null, 2));
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed; skipped: ${skipped.join("; ")}`);
process.exit(results.every((r) => r.pass) ? 0 : 1);
