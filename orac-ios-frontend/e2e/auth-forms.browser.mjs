// Batch 5.3 (B5d) browser checks for the signed-out forms. LOCAL SANDBOX, fictional data. No accounts are changed:
// the forgot-password and request-access submits are only exercised with invalid input.
// Usage: SANDBOX_WEB=http://localhost:5190 node e2e/auth-forms.browser.mjs [outDir]
import { chromium } from "playwright"; import fs from "node:fs";
const WEB = process.env.SANDBOX_WEB || "http://localhost:5190"; const OUT = process.argv[2] || "evidence"; fs.mkdirSync(OUT, { recursive: true });
const results = []; const skipped = ["Screen reader", "Real phone", "Safari/Firefox", "Password-reset email delivery (ORAC_PASSWORD_RESET_EMAIL_ENABLED not exercised)"];
const ok = (n, p, note = "") => { results.push({ name: n, pass: !!p, note }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${note ? " - " + note : ""}`); };
const b = await chromium.launch();
const page = async (path, v = { width: 1280, height: 900 }) => { const ctx = await b.newContext({ viewport: { width: v.width, height: v.height }, colorScheme: v.dark ? "dark" : "light" }); if (v.dark) await ctx.addInitScript(() => localStorage.setItem("orac-theme", "dark")); const p = await ctx.newPage(); await p.goto(`${WEB}${path}`); await p.waitForLoadState("networkidle").catch(() => {}); return { ctx, p }; };
const summary = (p) => p.getByRole("alert").filter({ hasText: "There is a problem" });
// login
{ const { ctx, p } = await page("/login");
  await p.getByRole("button", { name: /^Sign in/ }).first().click();
  ok("login: empty submit now explains itself (it used to do nothing)", await summary(p).isVisible());
  ok("login: summary takes focus and links to the email field", (await summary(p).evaluate((e) => e === document.activeElement)) && (await summary(p).getByRole("link", { name: "Enter your email address" }).count()) === 1);
  await summary(p).getByRole("link").first().click(); ok("login: link focuses the email input", (await p.evaluate(() => document.activeElement?.id)) === "login-email");
  ok("login: email input is marked invalid and described by its error", (await p.locator("#login-email").getAttribute("aria-invalid")) === "true" && (await p.locator("#login-email").getAttribute("aria-describedby")) === "login-email-error");
  ok("login: show-password toggle has an accessible name", (await p.getByRole("button", { name: "Show password" }).count()) === 1);
  await p.locator("#login-email").fill("admin@orac.co.zw"); ok("login: typing clears the email error", (await p.locator("#login-email-error").count()) === 0);
  await p.getByRole("button", { name: /^Sign in/ }).first().click(); await p.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 8000 }).catch(() => {});
  ok("login: email-only dev sign-in still works (password not required client-side)", !new URL(p.url()).pathname.startsWith("/login"), p.url());
  await ctx.close(); }
// forgot
{ const { ctx, p } = await page("/forgot-password");
  await p.locator("#forgot-email").fill("not-an-email"); await p.locator("form button[type=submit]").click();
  ok("forgot: malformed email gives a specific linked error, nothing is sent", (await summary(p).getByRole("link", { name: /format name@company\.com/ }).count()) === 1);
  await ctx.close(); }
// reset (a fictional, invalid token: the form is shown but we never submit a valid pair)
{ const { ctx, p } = await page("/reset-password#email=demo%40example.invalid&token=fictional");
  await p.locator("form button[type=submit]").click();
  ok("reset: empty submit puts the message on the new-password field", (await p.locator("#reset-new-password-error").count()) === 1 && (await summary(p).isVisible()));
  await p.locator("#reset-new-password").fill("longenough1"); await p.locator("#reset-confirm-password").fill("different22"); await p.locator("form button[type=submit]").click();
  ok("reset: mismatch is shown on the confirm field", /do not match/.test(await p.locator("#reset-confirm-password-error").textContent().catch(() => "")));
  ok("reset: both password fields have show/hide toggles", (await p.getByRole("button", { name: /Show (new password|password confirmation)/ }).count()) === 2);
  ok("reset: token was removed from the address bar", !new URL(p.url()).hash);
  await ctx.close(); }
// request access
{ const { ctx, p } = await page("/request-access");
  await p.locator("form button[type=submit]").click();
  ok("request access: name, email and role each get a linked message", (await summary(p).getByRole("link").count()) === 3);
  await summary(p).getByRole("link", { name: "Choose the role that matches your work" }).click();
  ok("request access: role link focuses the role picker", (await p.evaluate(() => document.activeElement?.id)) === "request-role");
  await ctx.close(); }
for (const v of [{ width: 390, height: 844 }, { width: 390, height: 844, dark: true }, { width: 320, height: 640 }]) for (const path of ["/login", "/request-access", "/forgot-password"]) {
  const { ctx, p } = await page(path, v); await p.locator("form button[type=submit]").first().click().catch(() => {});
  const fit = await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  const small = await p.locator("form input:visible, form button:visible").evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height < 40).length);
  ok(`${path} at ${v.width}${v.dark ? " dark" : ""}: no horizontal scroll, controls at least 40px`, fit && small === 0, `${small} small`);
  if (path === "/login" || v.width === 320) await p.screenshot({ path: `${OUT}/${path.slice(1)}_${v.width}${v.dark ? "_dark" : ""}.png` });
  await ctx.close();
}
await b.close(); fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ when: new Date().toISOString(), web: WEB, results, skipped }, null, 2));
console.log(`${results.filter((r) => r.pass).length}/${results.length} passed; skipped: ${skipped.join("; ")}`); process.exit(results.every((r) => r.pass) ? 0 : 1);
