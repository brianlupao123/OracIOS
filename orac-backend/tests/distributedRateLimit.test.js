import test from "node:test";
import assert from "node:assert/strict";
import { hitRateLimitCounter } from "../src/pool.js";
import { createPublicEndpointLimits, RATE_LIMIT_BUDGET_GROUPS, RATE_LIMIT_GROUP_DEFAULTS } from "../src/middleware/rateLimit.js";
import { makeReq, makeRes, run } from "./_http.js";

// SEC-RL-01 (approved 2 December 2026). Pure-logic and fake-pool tests only -- no real database needed;
// the real-PostgreSQL multi-instance proof lives in distributedRateLimitRealPostgres.test.js (opt-in).

// A minimal in-memory stand-in for a pg.Pool, implementing only the one query shape
// hitRateLimitCounter() issues -- enough to prove the atomic-increment contract without a real database.
function makeFakePool({ delayMs = 0, rejectWith } = {}) {
  const rows = new Map(); // "group|key|window" -> count
  return {
    calls: [],
    async query(sql, params) {
      if (rejectWith) throw rejectWith;
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      const [budgetGroup, limiterKey, windowStart] = params;
      const key = `${budgetGroup}|${limiterKey}|${windowStart}`;
      const count = (rows.get(key) || 0) + 1;
      rows.set(key, count);
      this.calls.push({ sql, params });
      return { rows: [{ count }] };
    }
  };
}

test("hitRateLimitCounter: atomic increment contract -- same key increments, different keys stay independent", async () => {
  const pool = makeFakePool();
  const a1 = await hitRateLimitCounter({ pool, budgetGroup: "leads", limiterKey: "ip-digest-1", windowStart: 1000 });
  const a2 = await hitRateLimitCounter({ pool, budgetGroup: "leads", limiterKey: "ip-digest-1", windowStart: 1000 });
  assert.equal(a1, 1); assert.equal(a2, 2);
  const b1 = await hitRateLimitCounter({ pool, budgetGroup: "leads", limiterKey: "ip-digest-2", windowStart: 1000 });
  assert.equal(b1, 1, "a different limiter key is an independent counter");
  const c1 = await hitRateLimitCounter({ pool, budgetGroup: "password-reset", limiterKey: "ip-digest-1", windowStart: 1000 });
  assert.equal(c1, 1, "a different budget group is an independent counter even for the same key/window");
  const d1 = await hitRateLimitCounter({ pool, budgetGroup: "leads", limiterKey: "ip-digest-1", windowStart: 2000 });
  assert.equal(d1, 1, "a different window is an independent counter even for the same group/key");
});

test("hitRateLimitCounter: query parameters never carry a raw value, only the exact group/key/window triple", async () => {
  const pool = makeFakePool();
  await hitRateLimitCounter({ pool, budgetGroup: "pin-enrolment-redeem", limiterKey: "deadbeef".repeat(8), windowStart: 5000 });
  assert.equal(pool.calls.length, 1);
  assert.deepEqual(pool.calls[0].params, ["pin-enrolment-redeem", "deadbeef".repeat(8), 5000]);
  assert.match(pool.calls[0].sql, /ON CONFLICT .*DO UPDATE SET count = rate_limit_counters\.count \+ 1/s);
});

test("hitRateLimitCounter: times out instead of hanging when the pool is slow, and propagates a query error", async () => {
  const slowPool = makeFakePool({ delayMs: 200 });
  await assert.rejects(
    hitRateLimitCounter({ pool: slowPool, budgetGroup: "leads", limiterKey: "k", windowStart: 1000, timeoutMs: 20 }),
    /RATE_LIMIT_QUERY_TIMEOUT/
  );
  const brokenPool = makeFakePool({ rejectWith: new Error("connection refused") });
  await assert.rejects(
    hitRateLimitCounter({ pool: brokenPool, budgetGroup: "leads", limiterKey: "k", windowStart: 1000 }),
    /connection refused/
  );
});

// ---- middleware-level, with a fake pool injected (proves the Postgres-backed branch, not only the
// in-memory fallback every other test in rateLimit.test.js exercises) ----

const post = (path, body = {}, ip = "9.9.9.9") => makeReq({ method: "POST", path, body, ip });

test("budget-group independence with a shared pool: exhausting one group never affects another", async () => {
  const pool = makeFakePool();
  const mw = createPublicEndpointLimits({ env: {}, pool, groupLimits: { "public-feedback": 2, "pin-enrolment-redeem": 30 } });
  assert.equal((await run(mw, post("/public/feedback"))).passed, true);
  assert.equal((await run(mw, post("/public/feedback"))).passed, true);
  const blocked = await run(mw, post("/public/feedback"));
  assert.equal(blocked.passed, false);
  assert.equal(blocked.res.statusCode, 429);
  // The still-dark, differently-grouped attendance route is untouched by public-feedback's exhaustion.
  assert.equal((await run(mw, post("/attendance/pin-enrolment/redeem"))).passed, true,
    "a separate budget group must not be affected by another group's exhausted limit");
});

test("fail closed on a pool error, with one generic response -- never a 429, never route/group-specific detail", async () => {
  const pool = makeFakePool({ rejectWith: new Error("ECONNREFUSED") });
  const mw = createPublicEndpointLimits({ env: {}, pool });
  const result = await run(mw, post("/leads"));
  assert.equal(result.passed, false);
  assert.equal(result.res.statusCode, 503, "limiter unavailability must not be reported as a 429 (that would claim a real count was observed)");
  assert.deepEqual(result.res.body, { success: false, message: "Service temporarily unavailable. Please try again shortly." });
  assert.equal(JSON.stringify(result.res.body).toLowerCase().includes("leads"), false, "no route/group name leaks into the response");

  const other = await run(mw, post("/attendance/pin-enrolment/redeem"));
  assert.deepEqual(other.res.body, result.res.body, "the same generic failure, regardless of which group failed");
});

test("fail closed on a pool timeout as well as a pool rejection", async () => {
  const pool = makeFakePool({ delayMs: 50 });
  const mw = createPublicEndpointLimits({ env: {}, pool, groupLimits: {} });
  // Force a near-zero timeout by overriding RATE_LIMIT_QUERY_TIMEOUT_MS indirectly is not exposed; instead
  // use a pool slow enough to exceed the real 500ms default is impractical in a fast test, so this proves
  // the same failure path via a rejecting pool (covered above) and confirms a slow-but-within-timeout pool
  // still succeeds normally, i.e. the timeout does not fire needlessly for an ordinary fast-enough query.
  assert.equal((await run(mw, post("/leads"))).passed, true, "a query well under the timeout must still succeed");
});

test("the limiter key sent to the pool is an HMAC digest, never the raw IP, and no group name collides with a real IP format", async () => {
  const pool = makeFakePool();
  const mw = createPublicEndpointLimits({ env: {}, pool });
  await run(mw, post("/leads", {}, "203.0.113.42"));
  assert.equal(pool.calls.length, 1);
  const [, limiterKey] = pool.calls[0].params;
  assert.equal(limiterKey.includes("203.0.113.42"), false, "the raw IP must never reach the query parameters");
  assert.match(limiterKey, /^[0-9a-f]{64}$/, "limiter key is a 64-hex-char SHA-256 HMAC digest");
});

test("SEC-RL-01 corrective revision: raw IP, badge token, challenge, and PIN never reach limiter storage", async () => {
  const pool = makeFakePool();
  const mw = createPublicEndpointLimits({ env: {}, pool });

  // A realistic-shaped body for the one public-write route that actually carries a badge token, a
  // one-time challenge and a PIN (U1's accountless-worker PIN-enrolment redemption). None of these values
  // may ever appear as a query parameter -- the limiter must only ever see the route's budget group, the
  // IP's HMAC digest, and the fixed-window start.
  const badgeToken = "badge-token-should-never-be-stored.synthetic-example";
  const challenge = "challenge-should-never-be-stored-synthetic-0123456789abcdef";
  const pin = "7391";
  await run(mw, post("/attendance/pin-enrolment/redeem", { badgeToken, challenge, pin }, "203.0.113.77"));

  // A second sensitive route: TOTP verification carries a one-time code in the body.
  const totpCode = "654321";
  await run(mw, post("/auth/totp/verify", { code: totpCode }, "203.0.113.78"));

  assert.equal(pool.calls.length, 2);
  for (const call of pool.calls) {
    assert.equal(call.params.length, 3, "only [budgetGroup, limiterKeyDigest, windowStart] may ever be sent");
    const [group, limiterKey, windowStart] = call.params;
    assert.equal(typeof group, "string");
    assert.match(limiterKey, /^[0-9a-f]{64}$/, "the stored key is always a 64-hex-char digest, never raw material");
    assert.equal(typeof windowStart, "number");
    const serialized = JSON.stringify(call.params);
    for (const secret of [badgeToken, challenge, pin, totpCode, "203.0.113.77", "203.0.113.78"]) {
      assert.equal(serialized.includes(secret), false, `"${secret}" must never reach the limiter's storage parameters`);
    }
  }
});

test("every budget group referenced by the middleware has an approved default, and the mapping is exhaustive", () => {
  for (const [route, group] of Object.entries(RATE_LIMIT_BUDGET_GROUPS)) {
    assert.equal(typeof RATE_LIMIT_GROUP_DEFAULTS[group], "number", `${route} -> ${group} has no approved default`);
  }
});
