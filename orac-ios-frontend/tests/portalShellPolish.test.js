import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { APP_TITLE, pageTitle, returnNotice } from "../src/pageTitle.js";
import { signInErrorText } from "../src/plainErrors.js";
import { sidebarGroups } from "../src/navModel.js";
import { ROLES } from "../src/accessPolicy.js";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

// The API client reads Vite settings, so load its real source with test settings.
const stored = new Map([["orac_token", "t"], ["orac_user", JSON.stringify({ id: "u1", role: "Sales" })]]);
globalThis.__ORAC_TEST_ENV__ = { PROD: false, VITE_API_BASE_URL: "http://api.test" };
globalThis.localStorage = { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, String(v)), removeItem: (k) => stored.delete(k) };
const clientSource = read("src/api/client.js").replaceAll("import.meta.env", "globalThis.__ORAC_TEST_ENV__");
const { auth, collections, serverErrorText } = await import(`data:text/javascript;base64,${Buffer.from(clientSource).toString("base64")}`);

test("every page a role can reach from the menu has its own browser title", () => {
  for (const role of Object.values(ROLES)) {
    const groups = sidebarGroups(role);
    for (const item of groups.flatMap((group) => group.items)) {
      assert.equal(pageTitle(item.path, groups), `${item.label} | ORAC`, `${role} ${item.path}`);
    }
  }
});

test("detail pages use the title of the menu entry they belong to", () => {
  const groups = sidebarGroups("Admin");
  const jobCards = groups.flatMap((g) => g.items).find((i) => i.path === "/job-cards");
  assert.equal(pageTitle("/job-cards/dc_123", groups), `${jobCards.label} | ORAC`);
  assert.equal(pageTitle("/job-cards/", groups), `${jobCards.label} | ORAC`);
  assert.equal(pageTitle("/job-cards-old", groups), APP_TITLE);
  assert.equal(pageTitle("/unknown", groups), APP_TITLE);
  assert.equal(pageTitle(undefined, []), APP_TITLE);
});

test("a person brought back Home is told why, without naming the page they were refused", () => {
  assert.match(returnNotice("no-access", "Finance"), /not part of the Finance role.*ORAC administrator/);
  assert.match(returnNotice("not-found", "Finance"), /does not exist or has moved/);
  assert.equal(returnNotice(undefined, "Finance"), "");
  assert.equal(returnNotice("something-else", "Finance"), "");

  const app = read("src/App.jsx");
  assert.match(app, /if \(!canAccessRoute\(user\.role, path\)\) return <AccessDeniedPage reason="no-access" \/>/);
  assert.match(app, /<Route path="\*" element=\{<AccessDeniedPage \/>\} \/>/);
  assert.match(read("src/layouts/PortalLayout.jsx"), /returnNotice\(location\.state\?\.returned, user\.role\)/);
});

test("page changes open at the top, but Back and Forward keep their place", () => {
  const announcer = read("src/components/RouteAnnouncer.jsx");
  assert.match(announcer, /navigationType !== "POP"\) window\.scrollTo\(0, 0\)/);
  assert.match(announcer, /!main\.contains\(document\.activeElement\)/);
  assert.match(announcer, /main\.tabIndex = -1;/);
});

test("sign-in problems are explained in plain words", () => {
  assert.match(signInErrorText({ status: 401, message: "Invalid credentials." }), /email or password is not right/);
  assert.match(signInErrorText({ status: 500, message: "Internal server error." }), /problem on our side/);
  assert.match(signInErrorText({ status: 503, message: "x" }), /problem on our side/);
  // Messages that already tell the person what to do are kept.
  assert.equal(signInErrorText({ status: 400, message: "Password is required." }), "Password is required.");
  assert.equal(signInErrorText({ status: 429, message: "Too many verification attempts. Please try again later." }), "Too many verification attempts. Please try again later.");
  assert.equal(signInErrorText({ network: true, message: "Could not reach the server." }), "Could not reach the server.");
  assert.match(signInErrorText(undefined), /did not work/);
});

test("only the generic server text is replaced, and a failed save says it may not have been saved", () => {
  assert.match(serverErrorText(500, "Internal server error."), /went wrong on our side/);
  assert.match(serverErrorText(500, "Internal server error.", "POST"), /may not have been saved/);
  assert.match(serverErrorText(500, "Internal server error.", "patch"), /may not have been saved/);
  assert.equal(serverErrorText(503, "The save queue is busy. Please try again."), "The save queue is busy. Please try again.");
  assert.equal(serverErrorText(409, "Internal server error."), "Internal server error.");
  assert.equal(serverErrorText(500, undefined), undefined);
});

test("the API client reports server faults and unreadable answers in plain words", async () => {
  const realFetch = globalThis.fetch;
  const reply = (status, type, text) => async () => new Response(text, { status, headers: { "content-type": type } });
  try {
    globalThis.fetch = reply(500, "application/json", JSON.stringify({ success: false, message: "Internal server error." }));
    await assert.rejects(collections.list("quotes"), (e) => e.status === 500 && /went wrong on our side/.test(e.message));
    globalThis.fetch = reply(502, "text/html", "<html>Bad gateway</html>");
    await assert.rejects(collections.list("quotes"), (e) => /may be restarting/.test(e.message) && /returned HTML instead of API data \(HTTP 502\)/.test(e.detail) && e.status === undefined);
    // A proxy's own 404 page must not sign the person out.
    globalThis.fetch = reply(404, "text/html", "<html>Not found</html>");
    assert.equal((await auth.restoreSession())?.id, "u1");
    assert.equal(stored.get("orac_token"), "t");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a page that fails to draw shows a message, and an old tab after a release is asked to reload", () => {
  const boundary = read("src/components/AppErrorBoundary.jsx");
  assert.match(boundary, /getDerivedStateFromError/);
  const pattern = new RegExp(/const OLD_VERSION = \/(.+)\/i;/.exec(boundary)[1], "i");
  assert.match("Failed to fetch dynamically imported module: /assets/AdminPage-x.js", pattern);
  assert.match("error loading dynamically imported module", pattern);
  assert.match("Importing a module script failed.", pattern);
  assert.doesNotMatch("Cannot read properties of undefined (reading 'map')", pattern);
  assert.match(read("src/main.jsx"), /<AppErrorBoundary>/);
  // The menu stays usable, and opening another page clears the message.
  assert.match(read("src/layouts/PortalLayout.jsx"), /<AppErrorBoundary resetKey=\{pathname\}>\{children\}<\/AppErrorBoundary>/);
});

test("new passwords and personal PINs can be checked before saving; the shared kiosk stays hidden", () => {
  assert.match(read("src/components/AdminUserFormModal.jsx"), /<PasswordInput id="user-password"/);
  const pins = read("src/components/AttendancePinPanel.jsx");
  assert.equal(pins.split("<PasswordInput").length - 1, 3);
  assert.doesNotMatch(pins, /type="password"/);
  assert.doesNotMatch(read("src/pages/AttendancePage.jsx"), /<PasswordInput/);
});
