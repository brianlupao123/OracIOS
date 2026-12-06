// Browser checks for the internal request form. LOCAL SANDBOX, fictional data only.
// Usage: SANDBOX_API=http://localhost:5072 SANDBOX_WEB=http://localhost:5190 node e2e/internal-request-form.browser.mjs [outDir]
import { chromium } from "playwright"; import fs from "node:fs";
const API = process.env.SANDBOX_API || "http://localhost:5072", WEB = process.env.SANDBOX_WEB || "http://localhost:5190"; const OUT = process.argv[2] || "evidence"; fs.mkdirSync(OUT, { recursive: true });
const results = []; const skipped = ["Screen reader", "Real phone", "Roles other than Supervisor in the browser", "Related record picker (no list endpoint exists; the ID stays typed and the server checks it)"];
const ok = (n, p, note = "") => { results.push({ name: n, pass: !!p, note }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${note ? " - " + note : ""}`); };
const lg = await (await fetch(`${API}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "supervisor@orac.co.zw" }) })).json();
const d = lg.data || lg; const token = d.token, user = d.user;
const b = await chromium.launch();
async function open(width = 1280, dark = false) {
  const c = await b.newContext({ viewport: { width, height: 900 }, colorScheme: dark ? "dark" : "light" });
  // The app reads only localStorage "orac-theme"; colorScheme alone left these runs light.
  if (dark) await c.addInitScript(() => localStorage.setItem("orac-theme", "dark"));
  await c.addInitScript(([t, u]) => { localStorage.setItem("orac_token", t); localStorage.setItem("orac_user", JSON.stringify(u)); }, [token, user]);
  const p = await c.newPage(); await p.goto(`${WEB}/internal-requests`); await p.locator("#iwr-type").waitFor(); return { c, p };
}
{ const { c, p } = await open();
  ok("every visible control has an associated label", await p.evaluate(() => [...document.querySelectorAll("form input:not([type=hidden]), form select, form textarea")].filter((e) => e.offsetParent && !e.labels?.length).length === 0));
  await p.locator("#iwr-type").selectOption({ label: "New technician registration" });
  ok("technician details group appears with six fields", (await p.locator('[data-evidence="technician-details"] input, [data-evidence="technician-details"] select').count()) === 6);
  await p.getByRole("button", { name: "Send request" }).click();
  const summary = p.getByRole("alert").filter({ hasText: "There is a problem" });
  ok("empty submit shows a summary that has focus", (await summary.isVisible()) && (await summary.evaluate((e) => document.activeElement === e)));
  const links = await summary.getByRole("link").allInnerTexts(); ok("summary lists all six technician fields", links.length === 6, links.join(" | "));
  await summary.getByRole("link", { name: /trade/i }).click(); ok("summary link moves focus to the trade control", (await p.evaluate(() => document.activeElement?.id)) === "iwr-trade");
  ok("field error is attached to its control", (await p.locator("#iwr-trade").getAttribute("aria-invalid")) === "true" && !!(await p.locator("#iwr-trade").getAttribute("aria-describedby")));
  await p.locator("#iwr-first-name").fill("Test"); ok("editing a field clears only its own error", (await summary.getByRole("link").count()) === 5);
  await p.locator("#iwr-last-name").fill("Person"); await p.locator("#iwr-national-id").fill("00-000000 X 00");
  await p.locator("#iwr-trade").selectOption({ index: 1 }); await p.locator("#iwr-worker-type").selectOption("contractor"); await p.locator("#iwr-phone").fill("0770000000");
  await p.screenshot({ path: `${OUT}/internal_request_technician_1280.png`, fullPage: true });
  await p.route("**/api/internal-work-requests", (r) => r.request().method() === "POST" ? r.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ success: false, message: "A technician with this national ID is already registered." }) }) : r.continue());
  await p.getByRole("button", { name: "Send request" }).click(); await summary.waitFor();
  ok("a server refusal appears in the summary and the typed values are kept", (await summary.innerText()).includes("already registered") && (await p.locator("#iwr-first-name").inputValue()) === "Test" && (await p.locator("#iwr-national-id").inputValue()) === "00-000000 X 00");
  await p.unroute("**/api/internal-work-requests");
  const persisted = await p.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }).includes("00-000000"));
  ok("the national ID is not written to browser storage", !persisted);
  const [resp] = await Promise.all([p.waitForResponse((r) => r.url().endsWith("/internal-work-requests") && r.request().method() === "POST"), p.getByRole("button", { name: "Send request" }).click()]);
  ok("a complete request is accepted by the server", [200, 201].includes(resp.status()), `status ${resp.status()}`);
  await p.getByText("Your request was sent").waitFor(); ok("form resets after success", (await p.locator("#iwr-type").inputValue()) === "");
  await c.close(); }
{ const { c, p } = await open();
  await p.locator("#iwr-type").selectOption({ label: "Administrative support" });
  ok("two recipients means a choice", (await p.locator("#iwr-recipient").count()) === 1);
  await p.getByRole("button", { name: "Send request" }).click();
  const links = await p.getByRole("alert").filter({ hasText: "There is a problem" }).getByRole("link").allInnerTexts();
  ok("empty submit names recipient, subject and description", links.length === 3, links.join(" | "));
  await p.locator("#iwr-type").selectOption({ label: "Field clarification" });
  ok("one recipient is shown as text, and the required related record type is offered", (await p.locator("#iwr-recipient").count()) === 0 && (await p.locator("#iwr-related-type").count()) === 1);
  ok("switching type clears the summary", (await p.getByText("There is a problem").count()) === 0);
  await p.locator("#iwr-subject").fill("Check the dispatch note"); await p.locator("#iwr-description").fill("Please confirm the access time.");
  await p.locator("#iwr-related-type").selectOption({ index: 1 }); ok("record ID field appears after choosing a type", (await p.locator("#iwr-related-id").count()) === 1);
  await p.getByRole("button", { name: "Send request" }).click();
  ok("a missing record ID is linked to its field", (await p.getByRole("link", { name: /ID of the related record/ }).count()) === 1);
  await p.locator("#iwr-related-id").fill("no_such_dispatch");
  await p.getByRole("button", { name: "Send request" }).click(); await p.waitForTimeout(800);
  const s = p.getByRole("alert").filter({ hasText: "There is a problem" });
  ok("an unknown related record is refused by the server, shown in the summary, form kept", (await s.count()) === 1 && (await p.locator("#iwr-subject").inputValue()) === "Check the dispatch note", (await s.innerText()).replace(/\n/g, " "));
  await c.close(); }
for (const [w, dark] of [[320, false], [390, false], [390, true]]) {
  const { c, p } = await open(w, dark); await p.locator("#iwr-type").selectOption({ label: "New technician registration" }); await p.getByRole("button", { name: "Send request" }).click();
  ok(`width ${w}${dark ? " dark" : ""}: no horizontal scroll`, !(await p.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)));
  ok(`width ${w}${dark ? " dark" : ""}: inputs are at least 44px tall`, await p.evaluate(() => [...document.querySelectorAll("form input, form select")].filter((e) => e.offsetParent).every((e) => e.getBoundingClientRect().height >= 43.5)));
  await p.screenshot({ path: `${OUT}/internal_request_form_${w}${dark ? "_dark" : ""}.png`, fullPage: true }); await c.close();
}
await b.close(); fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ when: new Date().toISOString(), api: API, web: WEB, results, skipped }, null, 2));
console.log(`${results.filter((r) => r.pass).length}/${results.length} passed; skipped: ${skipped.join("; ")}`); process.exit(results.every((r) => r.pass) ? 0 : 1);
