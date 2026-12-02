import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import jwt from "jsonwebtoken";
import express from "express";
import { config } from "../src/config.js";
import { persistenceMiddleware } from "../src/persistenceMiddleware.js";
import {
  createPublicEndpointLimits, PUBLIC_WRITE_ROUTES, RATE_LIMIT_BUDGET_GROUPS, RATE_LIMIT_GROUP_DEFAULTS,
  WindowCounter, readLimitConfig, normalizedEmail
} from "../src/middleware/rateLimit.js";
import { makeReq, makeRes, run } from "./_http.js";

function limiter(env = {}, clock = { t: 1_000_000 }, extra = {}) {
  const mw = createPublicEndpointLimits({ env, now: () => clock.t, ...extra });
  return { mw, clock };
}
const post = (path, body = {}, ip = "9.9.9.9") => makeReq({ method: "POST", path, body, ip });

// SEC-RL-01: createPublicEndpointLimits()'s returned middleware is now always async (it awaits the
// Postgres-backed group check when a `pool` is supplied). Every call through run() below is awaited --
// this is required for every test that exercises `mw`, not only the ones touching a grouped route,
// because an async function always returns a Promise regardless of which internal branch it takes.

test("public writes: per-IP window returns 429 with Retry-After, then recovers after the window", async () => {
  // groupLimits is test-only dependency injection (SEC-RL-01): production always uses the approved,
  // centralised RATE_LIMIT_GROUP_DEFAULTS; no environment variable controls these per-group numbers.
  const { mw, clock } = limiter({}, undefined, { groupLimits: { leads: 3 } });
  for (let i = 0; i < 3; i++) assert.equal((await run(mw, post("/leads"))).passed, true);
  const blocked = await run(mw, post("/leads"));
  assert.equal(blocked.passed, false);
  assert.equal(blocked.res.statusCode, 429);
  assert.equal(Number(blocked.res.headers["retry-after"]) >= 1, true);
  assert.equal(blocked.res.body.success, false);
  assert.equal((await run(mw, post("/leads", {}, "8.8.8.8"))).passed, true, "another IP is unaffected");
  clock.t += 15 * 60 * 1000 + 1;
  assert.equal((await run(mw, post("/leads"))).passed, true, "window reset");
});

test("per-email limit applies to reset/access routes and is case/space-insensitive", async () => {
  const { mw } = limiter({ RATE_LIMIT_PUBLIC_EMAIL_MAX: "2" });
  const r = (email, ip) => run(mw, post("/auth/request-password-reset", { email }, ip));
  assert.equal((await r("A@x.co", "1.1.1.1")).passed, true);
  assert.equal((await r(" a@X.CO ", "2.2.2.2")).passed, true);
  assert.equal((await r("a@x.co", "3.3.3.3")).res.statusCode, 429);
  assert.equal((await r("other@x.co", "3.3.3.3")).passed, true);
});

test("login: only 401 outcomes count against the email; success clears; other statuses ignored", async () => {
  const { mw } = limiter({ RATE_LIMIT_LOGIN_FAILURES_MAX: "3", RATE_LIMIT_LOGIN_ATTEMPTS_MAX: "1000" });
  const attempt = async (status) => {
    const req = post("/auth/login", { email: "Victim@x.co", password: "p" });
    const { res, passed } = await run(mw, req);
    if (passed) res.status(status).json({});
    return res;
  };
  await attempt(400); await attempt(400); await attempt(400); await attempt(400);
  assert.notEqual((await attempt(401)).statusCode, 429);
  await attempt(401);
  await attempt(200); // success clears the counter
  await attempt(401); await attempt(401);
  assert.notEqual((await attempt(401)).statusCode, 429, "counter was cleared by the success, third failure still allowed to run");
  const locked = await run(mw, post("/auth/login", { email: "victim@x.co", password: "p" }));
  assert.equal(locked.res.statusCode, 429);
  assert.ok(locked.res.headers["retry-after"]);
});

test("login: per-IP attempt ceiling is enforced regardless of email", async () => {
  const { mw } = limiter({ RATE_LIMIT_LOGIN_ATTEMPTS_MAX: "2" });
  assert.equal((await run(mw, post("/auth/login", { email: "a@x.co" }))).passed, true);
  assert.equal((await run(mw, post("/auth/login", { email: "b@x.co" }))).passed, true);
  assert.equal((await run(mw, post("/auth/login", { email: "c@x.co" }))).res.statusCode, 429);
});

test("protected writes require a valid signed token before persistence; GETs remain unauthenticated here", async () => {
  const { mw } = limiter({ RATE_LIMIT_API_WRITE_MAX: "10", RATE_LIMIT_WINDOW_MS: "60000" });
  for (let i = 0; i < 5; i++) {
    assert.equal((await run(mw, makeReq({ method: "GET", path: "/leads" }))).passed, true);
  }
  const missing = await run(mw, post("/quotes"));
  assert.equal(missing.passed, false);
  assert.equal(missing.res.statusCode, 401);
  const invalid = await run(mw, makeReq({ method: "POST", path: "/quotes", headers: { authorization: "Bearer not-a-token" } }));
  assert.equal(invalid.passed, false);
  assert.equal(invalid.res.statusCode, 401);
  const validToken = jwt.sign({ id: "u-test" }, config.jwtSecret);
  assert.equal((await run(mw, makeReq({ method: "POST", path: "/quotes", headers: { authorization: `Bearer ${validToken}` } }))).passed, true);
  const burst = limiter({ RATE_LIMIT_API_WRITE_MAX: "1", RATE_LIMIT_WINDOW_MS: "60000" }).mw;
  assert.equal((await run(burst, post("/protected"))).res.statusCode, 401);
  assert.equal((await run(burst, post("/protected"))).res.statusCode, 429);
});

test("missing and invalid credentials are refused before persistence reads the store", async () => {
  let storeReads = 0;
  const store = {
    async read() { storeReads += 1; return { db: {}, release: async () => {} }; },
    async write() {},
    async release() {}
  };
  const app = express();
  app.use(express.json());
  app.use("/api", createPublicEndpointLimits({ env: {} }));
  app.use("/api", persistenceMiddleware(store));
  app.post("/api/protected", (req, res) => res.json({ success: true }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/protected`;
    const missing = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(missing.status, 401);
    const invalid = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer forged" }, body: "{}" });
    assert.equal(invalid.status, 401);
    assert.equal(storeReads, 0);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("RATE_LIMIT_DISABLED=true turns the limiter off (explicit opt-out only)", async () => {
  const { mw } = limiter({ RATE_LIMIT_DISABLED: "true" }, undefined, { groupLimits: { leads: 1 } });
  for (let i = 0; i < 5; i++) assert.equal((await run(mw, post("/leads"))).passed, true);
  assert.equal(readLimitConfig({}).disabled, false);
  assert.equal(readLimitConfig({ RATE_LIMIT_DISABLED: "1" }).disabled, false, "only the literal string 'true' disables");
});

test("config: invalid or non-positive env values fall back to defaults", () => {
  const cfg = readLimitConfig({ RATE_LIMIT_PUBLIC_WRITE_MAX: "-4", RATE_LIMIT_WINDOW_MS: "abc", RATE_LIMIT_LOGIN_FAILURES_MAX: "0" });
  assert.equal(cfg.publicWritesPerIp, 30);
  assert.equal(cfg.windowMs, 15 * 60 * 1000);
  assert.equal(cfg.loginFailuresPerEmail, 10);
  assert.equal(cfg.apiWritesPerIp, 300);
});

test("WindowCounter stays bounded and fails closed when full", () => {
  let t = 0;
  const c = new WindowCounter({ windowMs: 1000, now: () => t });
  for (let i = 0; i < 10050; i++) c.hit(`k${i}`);
  assert.ok(c.entries.size <= 10001, `entries ${c.entries.size}`);
  assert.ok(c.entries.get("__overflow__").count >= 50);
  assert.ok(c.peek("victim-not-in-map").count >= 50, "an unseen email must see the saturated overflow budget");
  t = 2000; c.hit("fresh");
  assert.equal(c.peek("k1").count, 0, "expired entries read as zero");
});

test("normalizedEmail tolerates missing/odd bodies", () => {
  assert.equal(normalizedEmail({ body: undefined }), "");
  assert.equal(normalizedEmail({ body: { email: 42 } }), "");
  assert.equal(normalizedEmail({ body: { email: "  A@B.co " } }), "a@b.co");
});

test("the limiter's route table equals the public write routes declared in router.js", () => {
  const src = readFileSync(new URL("../src/router.js", import.meta.url), "utf8").replace(/\r/g, "");
  const publicSection = src.slice(0, src.indexOf("router.use(authMiddleware)"));
  const found = [...publicSection.matchAll(/^router\.(post|put|patch|delete)\("([^"]+)"/gm)].map((m) => `${m[1].toUpperCase()} ${m[2]}`);
  const publicModule = readFileSync(new URL("../src/modules/public/routes.js", import.meta.url), "utf8");
  for (const match of publicModule.matchAll(/^router\.(post|put|patch|delete)\("(\/public\/[^"]+)"/gm)) {
    found.push(`${match[1].toUpperCase()} ${match[2]}`);
  }
  const expected = PUBLIC_WRITE_ROUTES.concat("POST /auth/login").sort();
  assert.deepEqual(found.sort(), expected, "a new unauthenticated write route must be added to PUBLIC_WRITE_ROUTES");
});

// SEC-RL-01 (approved 2 December 2026): "no combined public-write budget" -- every PUBLIC_WRITE_ROUTES
// entry must be assigned to exactly one named budget group, and every group must have an approved default.
test("every public write route is assigned to exactly one rate-limit budget group, and every group has a default", () => {
  assert.deepEqual(
    Object.keys(RATE_LIMIT_BUDGET_GROUPS).sort(),
    PUBLIC_WRITE_ROUTES.slice().sort(),
    "a new PUBLIC_WRITE_ROUTES entry must be assigned a budget group in RATE_LIMIT_BUDGET_GROUPS"
  );
  const groupsUsed = new Set(Object.values(RATE_LIMIT_BUDGET_GROUPS));
  for (const group of groupsUsed) {
    assert.equal(typeof RATE_LIMIT_GROUP_DEFAULTS[group], "number", `group "${group}" has no approved default`);
  }
  assert.equal(groupsUsed.size, Object.keys(RATE_LIMIT_GROUP_DEFAULTS).length, "no unused default is left behind");
});

test("server.js mounts the limiter before persistenceMiddleware", () => {
  const src = readFileSync(new URL("../server.js", import.meta.url), "utf8").replace(/\r/g, "");
  const limit = src.indexOf("createPublicEndpointLimits(");
  const persist = src.indexOf("persistenceMiddleware(store)");
  const json = src.indexOf("express.json(");
  assert.ok(json > -1 && limit > json, "limiter must run after body parsing (it reads the email)");
  assert.ok(persist > limit, "limiter must run before the store lock is taken");
});
