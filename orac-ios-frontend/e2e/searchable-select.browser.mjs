// Browser checks for the shared SearchableSelect additions. Usage: SANDBOX_WEB=http://localhost:5190 node e2e/searchable-select.browser.mjs [outDir]
// Needs `npx vite` serving this checkout (dev server). Fictional data only.
import { chromium } from "playwright"; import fs from "node:fs";
const WEB = process.env.SANDBOX_WEB || "http://localhost:5190"; const OUT = process.argv[2] || "evidence"; fs.mkdirSync(OUT, { recursive: true });
const results = []; const ok = (n, p, note = "") => { results.push({ name: n, pass: !!p, note }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${note ? " - " + note : ""}`); };
const b = await chromium.launch();
for (const [w, dark] of [[1280, false], [390, false], [390, true]]) {
  const c = await b.newContext({ viewport: { width: w, height: 800 }, colorScheme: dark ? "dark" : "light" }); const p = await c.newPage();
  await p.goto(`${WEB}/e2e/harness/select.html`); const tag = `${w}${dark ? " dark" : ""}`;
  ok(`${tag}: unlisted saved value is shown as unavailable, not empty`, (await p.locator("#pick").innerText()).includes("no longer available"));
  await p.locator("#pick").click(); await p.keyboard.press("Tab");
  ok(`${tag}: Tab from the filter reaches the footer action`, await p.evaluate(() => document.activeElement?.textContent?.includes("Request a new client")));
  await p.screenshot({ path: `${OUT}/select_footer_${w}${dark ? "_dark" : ""}.png` });
  await p.keyboard.press("Enter");
  ok(`${tag}: footer closes the list, returns focus to the control, then runs the action once`, (await p.evaluate(() => document.activeElement?.id)) === "pick" && (await p.locator("#req").innerText()) === "requests:1" && (await p.getByRole("listbox").count()) === 0);
  ok(`${tag}: typed text elsewhere and value are kept`, (await p.locator("#other").inputValue()) === "typed text" && (await p.locator("#val").innerText()) === "value:gone");
  await p.locator("#pick").click(); await p.keyboard.press("Escape");
  ok(`${tag}: Escape returns focus to the control`, (await p.evaluate(() => document.activeElement?.id)) === "pick");
  await p.locator("#toggle").click();
  ok(`${tag}: loading disables the control and says Loading`, (await p.locator("#pick").isDisabled()) && (await p.locator("#pick").innerText()).includes("Loading"));
  const small = await p.evaluate(() => document.getElementById("pick").getBoundingClientRect().height < 44); ok(`${tag}: control at least 44px tall`, !small);
  await c.close();
}
await b.close(); fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ when: new Date().toISOString(), web: WEB, results }, null, 2));
console.log(`${results.filter((r) => r.pass).length}/${results.length} passed`); process.exit(results.every((r) => r.pass) ? 0 : 1);
