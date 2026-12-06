// Batch 4.1 (B4h) browser checks for the Fleet dialogs. LOCAL SANDBOX, fictional data. The server refusal is simulated
// in the browser (request routing), so no fleet record is written.
import { chromium } from "playwright"; import fs from "node:fs";
const API = process.env.SANDBOX_API || "http://localhost:5072", WEB = process.env.SANDBOX_WEB || "http://localhost:5190";
const OUT = process.argv[2] || "evidence"; fs.mkdirSync(OUT, { recursive: true });
const results = []; const ok = (n, p, note = "") => { results.push({ name: n, pass: !!p, note }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${note ? " - " + note : ""}`); };
const r = await fetch(`${API}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "admin@orac.co.zw" }) }); const j = await r.json(); const d = j.data || j;
const b = await chromium.launch();
async function open(v = { width: 1280, height: 900 }) {
  const ctx = await b.newContext({ viewport: { width: v.width, height: v.height }, colorScheme: v.dark ? "dark" : "light" });
  await ctx.addInitScript(([t, u, dk]) => { localStorage.setItem("orac_token", t); localStorage.setItem("orac_user", JSON.stringify(u)); if (dk) localStorage.setItem("orac-theme", "dark"); }, [d.token, d.user || j.user, !!v.dark]);
  await ctx.route("**/api/fleet/vehicles", (route) => route.request().method() === "POST" ? route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ success: false, message: "A vehicle with this plate number is already registered (simulated)." }) }) : route.continue());
  const p = await ctx.newPage(); await p.goto(`${WEB}/fleet`); await p.waitForLoadState("networkidle").catch(() => {}); return { ctx, p };
}
{ const { ctx, p } = await open();
  await p.getByRole("button", { name: "+ Register New Vehicle" }).click(); const dlg = p.getByRole("dialog", { name: "Register Fleet Vehicle" }); await dlg.waitFor();
  await p.locator("#fleet-model").fill(""); await dlg.getByRole("button", { name: "Register Vehicle" }).click();
  const s = dlg.getByRole("alert").filter({ hasText: "There is a problem" });
  ok("vehicle: empty fields give a linked summary inside the dialog, focused", (await s.isVisible()) && (await s.evaluate((e) => e === document.activeElement)));
  ok("vehicle: one message per missing field (plate, model, VID number)", (await s.getByRole("link").count()) === 3, String(await s.getByRole("link").count()));
  await s.getByRole("link", { name: "Enter the plate number" }).click(); ok("vehicle: summary link focuses the plate field", (await p.evaluate(() => document.activeElement?.id)) === "fleet-plate-number");
  await p.locator("#fleet-plate-number").fill("DEMO-001"); ok("vehicle: typing clears only that error", (await p.locator("#fleet-plate-number-error").count()) === 0 && (await p.locator("#fleet-model-error").count()) === 1);
  await p.locator("#fleet-model").fill("Fictional 4x4"); await p.locator("#fleet-vid-certificate-number").fill("VID-DEMO-1");
  await dlg.getByRole("button", { name: "Register Vehicle" }).click(); await p.waitForTimeout(500);
  ok("vehicle: a server refusal is shown inside the dialog (it used to go to the page banner behind it)", (await dlg.getByText("already registered (simulated)").count()) === 1);
  ok("vehicle: the dialog stays open with the typed values", (await p.locator("#fleet-plate-number").inputValue()) === "DEMO-001" && (await p.locator("#fleet-model").inputValue()) === "Fictional 4x4");
  await p.screenshot({ path: `${OUT}/fleet_vehicle_refusal_1280.png` });
  await p.keyboard.press("Escape"); await p.getByRole("button", { name: "+ Register New Vehicle" }).click();
  ok("vehicle: reopening starts without the old problems", (await dlg.getByRole("alert").count()) === 0);
  await ctx.close(); }
{ const { ctx, p } = await open(); await p.getByRole("button", { name: "+ Log Fuel Voucher" }).first().click(); const dlg = p.getByRole("dialog", { name: "Log Fuel Voucher" }); await dlg.waitFor();
  await p.locator("#fleet-litres").fill("0"); await dlg.getByRole("button", { name: "Save Fuel Log" }).click();
  ok("fuel: litres must be more than 0 (server rule) and vehicle/voucher are asked for", (await dlg.getByRole("link", { name: "Litres must be more than 0" }).count()) === 1 && (await dlg.getByRole("link", { name: "Choose a vehicle" }).count()) === 1);
  await ctx.close(); }
for (const v of [{ width: 390, height: 844 }, { width: 390, height: 844, dark: true }, { width: 320, height: 640 }]) {
  const { ctx, p } = await open(v); await p.getByRole("button", { name: "+ Register New Vehicle" }).click(); const dlg = p.getByRole("dialog"); await dlg.waitFor();
  await dlg.getByRole("button", { name: "Register Vehicle" }).click();
  const small = await dlg.locator("input:visible, select:visible").evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height < 44).length);
  const fit = await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  ok(`width ${v.width}${v.dark ? " dark" : ""}: vehicle dialog fits, inputs at least 44px`, fit && small === 0, `${small} small`);
  await p.screenshot({ path: `${OUT}/fleet_vehicle_${v.width}${v.dark ? "_dark" : ""}.png` }); await ctx.close();
}
await b.close(); fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ when: new Date().toISOString(), results, skipped: ["Screen reader", "Real phone", "Safari/Firefox"] }, null, 2));
console.log(`${results.filter((x) => x.pass).length}/${results.length} passed`); process.exit(results.every((x) => x.pass) ? 0 : 1);
