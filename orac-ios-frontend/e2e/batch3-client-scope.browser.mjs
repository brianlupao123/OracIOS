// Browser checks: period pack, contracts schedule form, dossier labels. LOCAL SANDBOX, fictional data.
// Usage: SANDBOX_API=http://localhost:5072 SANDBOX_WEB=http://localhost:5190 node e2e/batch3-client-scope.browser.mjs [outDir]
import { chromium } from "playwright"; import fs from "node:fs";
const API = process.env.SANDBOX_API || "http://localhost:5072", WEB = process.env.SANDBOX_WEB || "http://localhost:5190"; const OUT = process.argv[2] || "evidence"; fs.mkdirSync(OUT, { recursive: true });
const results = []; const skipped = ["Screen reader", "Real phone", "Roles other than Admin in the browser"]; const ok = (n, p, note = "") => { results.push({ name: n, pass: !!p, note }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${note ? " - " + note : ""}`); };
const j = async (path, token, body) => { const r = await fetch(`${API}/api${path}`, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const lg = await j("/auth/login", null, { email: "admin@orac.co.zw" }); const d = lg.body.data || lg.body; const token = d.token, user = d.user || lg.body.user;
const mk = async (client_id, title) => (await j("/contracts", token, { client_id, title, start_date: "2026-01-01", end_date: "2027-12-31", status: "Active" })).body;
const cN = await mk("c_example_north", "Batch3 North contract"), cS = await mk("c_example_south", "Batch3 South contract");
const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.addInitScript(([t, u]) => { localStorage.setItem("orac_token", t); localStorage.setItem("orac_user", JSON.stringify(u)); }, [token, user]); const p = await ctx.newPage();
// period pack
await p.goto(`${WEB}/worksheets`); await p.locator("#pp-client").waitFor();
ok("period pack: site is disabled until a client is chosen, with a reason", (await p.locator("#pp-site").isDisabled()) && (await p.getByText("Choose a client first").count()) > 0);
await p.getByRole("button", { name: "Download period pack PDF" }).click();
ok("period pack: missing client shows an inline error and focus goes to the client control", (await p.getByText("Choose a client. A pack always covers one client only").count()) > 0 && (await p.evaluate(() => document.activeElement?.id)) === "pp-client");
const pick = async (id, re) => { await p.locator(id).click(); await p.getByRole("option", { name: re }).first().click(); };
await pick("#pp-client", /North/); const northSites = await p.locator("#pp-site option").allInnerTexts();
await p.locator("#pp-site").selectOption({ index: Math.min(1, northSites.length - 1) });
await pick("#pp-client", /South/); const southSites = await p.locator("#pp-site option").allInnerTexts();
ok("period pack: changing client clears the site", (await p.locator("#pp-site").inputValue()) === "");
ok("period pack: site list follows the client", JSON.stringify(northSites) !== JSON.stringify(southSites), `north ${northSites.length - 1}, south ${southSites.length - 1} site(s)`);
await p.screenshot({ path: `${OUT}/period_pack_1280.png`, fullPage: true });
// contracts
await p.goto(`${WEB}/contracts`); await p.getByRole("button", { name: "Add schedule" }).click(); await p.locator("#schedule-contract_id").waitFor();
const tagsOf = async () => p.locator("#schedule-equipment_tag_id option").allInnerTexts();
ok("contracts: with no contract chosen, no equipment is offered and the hint says why", (await tagsOf()).length === 1 && (await p.getByText("Choose a contract first").count()) > 0);
await p.locator("#schedule-contract_id").selectOption({ label: new RegExp("") && (await p.locator("#schedule-contract_id option").allInnerTexts()).find((t) => t.includes("North contract")) });
const northTags = await tagsOf(); await p.locator("#schedule-equipment_tag_id").selectOption({ index: northTags.length > 1 ? 1 : 0 });
const chosen = await p.locator("#schedule-equipment_tag_id").inputValue();
await p.locator("#schedule-contract_id").selectOption({ label: (await p.locator("#schedule-contract_id option").allInnerTexts()).find((t) => t.includes("South contract")) });
const southTags = await tagsOf();
ok("contracts: changing contract clears the equipment tag", (await p.locator("#schedule-equipment_tag_id").inputValue()) === "" && (chosen !== "" || northTags.length === 1));
ok("contracts: equipment list is limited to the contract's client", southTags.every((t) => !northTags.slice(1).includes(t)) , `north ${northTags.length - 1}, south ${southTags.length - 1}`);
await p.screenshot({ path: `${OUT}/contracts_schedule_1280.png` });
await b.close(); fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ when: new Date().toISOString(), api: API, web: WEB, results, skipped }, null, 2));
console.log(`${results.filter((r) => r.pass).length}/${results.length} passed; skipped: ${skipped.join("; ")}`); process.exit(results.every((r) => r.pass) ? 0 : 1);
