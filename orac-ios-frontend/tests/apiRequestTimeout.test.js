import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Load the real client with a short deadline so the test does not wait a minute.
const original = readFileSync(new URL("../src/api/client.js", import.meta.url), "utf8");
assert.match(original, /export const REQUEST_TIMEOUT_MS = 60_000;/);
const source = original
  .replace("export const REQUEST_TIMEOUT_MS = 60_000;", "export const REQUEST_TIMEOUT_MS = 40;")
  .replaceAll("import.meta.env", "globalThis.__ORAC_TEST_ENV__");
const store = new Map([["orac_token", "t"]]);
globalThis.__ORAC_TEST_ENV__ = { PROD: false, VITE_API_BASE_URL: "http://api.test" };
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };

let mode = "hang";
globalThis.fetch = (url, options = {}) => new Promise((resolve, reject) => {
  if (mode === "ok") {
    resolve({ ok: true, status: 200, json: async () => ({ success: true, data: { ok: true } }) });
    return;
  }
  if (mode === "offline") {
    reject(new TypeError("Failed to fetch"));
    return;
  }
  if (typeof mode === "number") {
    resolve({ ok: false, status: mode, json: async () => ({ success: false, message: "No" }) });
    return;
  }
  if (mode === "proxy page") {
    resolve({ ok: false, status: 502, headers: { get: () => "text/html" }, text: async () => "<html>Bad gateway</html>" });
    return;
  }
  // "hang": a server that never answers; only an abort ends it.
  options.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
});

const { auth, notifications } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);

test("a request the server never answers ends with a clear timeout instead of spinning forever", async () => {
  mode = "hang";
  const started = Date.now();
  await assert.rejects(notifications.markRead("n_1"), (error) => {
    assert.equal(error.timeout, true);
    assert.equal(error.network, true, "pages keep unsent drafts on a timeout");
    assert.match(error.message, /took too long/);
    assert.match(error.message, /may not have been saved/);
    return true;
  });
  assert.ok(Date.now() - started < 2000);
});

test("an offline failure keeps its existing message and is not reported as a timeout", async () => {
  mode = "offline";
  await assert.rejects(notifications.markRead("n_2"), (error) => {
    assert.equal(error.network, true);
    assert.equal(error.timeout, undefined);
    assert.match(error.message, /Could not reach the server/);
    return true;
  });
});

test("a normal answer is unaffected by the deadline", async () => {
  mode = "ok";
  const result = await notifications.markRead("n_3");
  assert.deepEqual(result, { ok: true });
});

test("opening a page while the server cannot be reached keeps the sign-in; a refusal from the server ends it", async () => {
  const signIn = () => { store.set("orac_token", "t"); store.set("orac_user", JSON.stringify({ id: "u1", role: "Sales" })); };
  for (const down of ["offline", "hang", "proxy page", 429, 500, 503]) {
    signIn();
    mode = down;
    assert.deepEqual(await auth.restoreSession(), { id: "u1", role: "Sales" }, `${down}`);
    assert.equal(store.get("orac_token"), "t", `${down}: still signed in`);
  }
  for (const refused of [401, 403, 404]) {
    signIn();
    mode = refused;
    assert.equal(await auth.restoreSession(), null, `${refused}`);
    assert.deepEqual([store.has("orac_token"), store.has("orac_user")], [false, false], `${refused}: signed out`);
  }
});
