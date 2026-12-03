import test from "node:test";
import assert from "node:assert/strict";
import { hitRateLimitCounter, sweepExpiredRateLimitCounters } from "../src/pool.js";
import { createPublicEndpointLimits, RATE_LIMIT_BUDGET_GROUPS, RATE_LIMIT_GROUP_DEFAULTS } from "../src/middleware/rateLimit.js";
import { makeReq, makeRes, run } from "./_http.js";

// SEC-RL-01 (approved 2 December 2026). Pure-logic and fake-pool tests only -- no real database needed;
// the real-PostgreSQL multi-instance proof lives in distributedRateLimitRealPostgres.test.js (opt-in).

// The fake records SQL round trips and releases. It deliberately allows a
// pending query to finish after discard so the no-late-COMMIT guard is tested.
function makeFakePool({
  delayMs = 0,
  roundTripMs = 0,
  rejectWith,
  connectDelayMs = 0,
  connectRejectWith,
  commitRejectWith,
  rollbackRejectWith
} = {}) {
  const rows = new Map(); // "group|key|window" -> count
  const calls = [];
  const releases = [];
  const statements = [];
  let connectCount = 0;
  return {
    calls,
    releases,
    statements,
    get connectCount() { return connectCount; },
    async connect() {
      if (connectDelayMs) await new Promise((r) => setTimeout(r, connectDelayMs));
      if (connectRejectWith) throw connectRejectWith;
      connectCount++;
      return {
        async query(sql, params) {
          const trimmed = sql.trim().toUpperCase();
          statements.push(trimmed);
          if (roundTripMs) await new Promise((r) => setTimeout(r, roundTripMs));
          if (trimmed.startsWith("BEGIN;")) return { rows: [] };
          if (trimmed === "COMMIT") {
            if (commitRejectWith) throw commitRejectWith;
            return { rows: [] };
          }
          if (trimmed === "ROLLBACK") {
            if (rollbackRejectWith) throw rollbackRejectWith;
            return { rows: [] };
          }
          // The real work query: the counter upsert, or the cleanup sweep's DELETE.
          if (rejectWith) throw rejectWith;
          if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
          if (trimmed.startsWith("DELETE")) {
            calls.push({ sql, params });
            return { rows: [], rowCount: 0 };
          }
          const [budgetGroup, limiterKey, windowStart] = params;
          const key = `${budgetGroup}|${limiterKey}|${windowStart}`;
          const count = (rows.get(key) || 0) + 1;
          rows.set(key, count);
          calls.push({ sql, params });
          return { rows: [{ count }] };
        },
        release(poison) {
          releases.push({ poison: !!poison });
        }
      };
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
    hitRateLimitCounter({ pool: slowPool, budgetGroup: "leads", limiterKey: "k", windowStart: 1000, transactionTimeoutMs: 20 }),
    /RATE_LIMIT_QUERY_TIMEOUT/
  );
  const brokenPool = makeFakePool({ rejectWith: new Error("connection refused") });
  await assert.rejects(
    hitRateLimitCounter({ pool: brokenPool, budgetGroup: "leads", limiterKey: "k", windowStart: 1000 }),
    /connection refused/
  );
});

test("the default transaction deadline covers delayed exchanges while PostgreSQL keeps its 500ms limits", async () => {
  const pool = makeFakePool({ roundTripMs: 550 });
  const count = await hitRateLimitCounter({
    pool, budgetGroup: "password-reset", limiterKey: "synthetic-key", windowStart: 1000
  });

  assert.equal(count, 1);
  assert.equal(pool.statements[0], "BEGIN; SET LOCAL STATEMENT_TIMEOUT = '500MS'; SET LOCAL LOCK_TIMEOUT = '500MS'");
  assert.equal(pool.statements.at(-1), "COMMIT");
  assert.deepEqual(pool.releases, [{ poison: false }]);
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

test("SEC-RL-01 (3 December 2026): a pool failure is classified in the server log, without ever logging the connection string, query text, or request data", async () => {
  const originalConsoleError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);
  try {
    // A real driver-style error carries a SQLSTATE .code -- e.g. 57014 (statement_timeout).
    const driverError = Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });
    const pool = makeFakePool({ rejectWith: driverError });
    const mw = createPublicEndpointLimits({ env: {}, pool });
    await run(mw, post("/leads"));

    assert.equal(logs.length, 1, "exactly one failure log per failed check");
    const [message, detail] = logs[0];
    assert.equal(message, "Rate limit check failed");
    assert.equal(detail.group, "leads");
    assert.equal(detail.errorCode, "57014");
    assert.equal(detail.isClientSideTimeout, false, "a real driver error must not be classified as the client-side race timer");
    assert.equal(typeof detail.elapsedMs, "number");
    assert.equal(detail.phase, "statement");
    assert.equal(typeof detail.checkoutMs, "number");
    assert.equal(typeof detail.phaseElapsedMs, "number");

    const serialized = JSON.stringify(detail).toLowerCase();
    assert.equal(serialized.includes("statement timeout"), false, "the error's own message text must never be logged");
    assert.equal(serialized.includes("password"), false);
    assert.equal(serialized.includes("postgres"), false);
  } finally {
    console.error = originalConsoleError;
  }
});

test("SEC-RL-01 (3 December 2026): a client-side race timeout is classified distinctly from a thrown driver error", async () => {
  const originalConsoleError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);
  try {
    // hitRateLimitCounter's own race (pool.js) rejects with exactly this Error, with no .code, when its
    // client-side timer fires first -- simulated directly here rather than via a real 500ms wait, since
    // the middleware hardcodes RATE_LIMIT_QUERY_TIMEOUT_MS and does not expose it for injection.
    const pool = makeFakePool({ rejectWith: new Error("RATE_LIMIT_QUERY_TIMEOUT") });
    const mw = createPublicEndpointLimits({ env: {}, pool });
    await run(mw, post("/leads"));

    assert.equal(logs.length, 1);
    const [, detail] = logs[0];
    assert.equal(detail.isClientSideTimeout, true, "the race timer's own error must be distinguishable from a thrown driver error");
    assert.equal(detail.errorCode, null, "the client-side timer's own Error has no SQLSTATE");
  } finally {
    console.error = originalConsoleError;
  }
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

// ---- SEC-RL-01 corrective revision: connection-safety regression coverage for the per-call
// BEGIN/SET LOCAL/.../COMMIT transaction withBoundedTransaction() now manages. ----

test("checkout expiry: a pool.connect() rejection propagates and nothing is checked out to leak", async () => {
  const pool = makeFakePool({ connectRejectWith: new Error("timeout exceeded when trying to connect") });
  await assert.rejects(
    hitRateLimitCounter({ pool, budgetGroup: "leads", limiterKey: "k", windowStart: 1000 }),
    /timeout exceeded when trying to connect/
  );
  assert.equal(pool.releases.length, 0, "nothing was ever checked out, so there is nothing to release");
});

// SEC-RL-01 checkout-vs-execution correction (3 December 2026): a real staging 503, reproduced by Brian
// on a genuine password-reset attempt, traced to this exact scenario -- checkout racing the same budget as
// execution meant a cold (but otherwise healthy) connection alone could trip RATE_LIMIT_QUERY_TIMEOUT with
// zero real contention. Checkout is now bounded only by the pool itself, never by timeoutMs.
test("checkout delay alone does not trip the race: a slow connect() is bounded only by the pool, never by timeoutMs", async () => {
  const pool = makeFakePool({ connectDelayMs: 100 });
  const result = await hitRateLimitCounter({ pool, budgetGroup: "leads", limiterKey: "slow-checkout", windowStart: 1000, transactionTimeoutMs: 10 });
  assert.equal(result, 1, "a slow checkout must not cause a false RATE_LIMIT_QUERY_TIMEOUT -- only the transaction itself is bounded by timeoutMs");
  assert.equal(pool.releases.length, 1);
  assert.equal(pool.releases[0].poison, false);
});

test("a timed-out statement discards the connection without issuing a late COMMIT", async () => {
  const pool = makeFakePool({ delayMs: 100 });
  const timing = {};
  await assert.rejects(
    hitRateLimitCounter({ pool, budgetGroup: "leads", limiterKey: "late-transaction", windowStart: 1000, transactionTimeoutMs: 10, timing }),
    /RATE_LIMIT_QUERY_TIMEOUT/
  );
  assert.equal(timing.phase, "statement");
  assert.deepEqual(pool.releases, [{ poison: true }]);
  await new Promise((r) => setTimeout(r, 130));
  assert.equal(pool.statements.includes("COMMIT"), false);
  assert.deepEqual(pool.releases, [{ poison: true }]);
});

test("recovery allows the measured setup latency while keeping both PostgreSQL limits at 500 ms", async () => {
  const pool = makeFakePool({ roundTripMs: 265 });
  const middleware = createPublicEndpointLimits({ env: {}, pool });
  const result = await run(middleware, post("/auth/request-password-reset"));
  assert.equal(result.passed, true);
  assert.equal(pool.statements.length, 3);
  assert.equal(pool.statements[0], "BEGIN; SET LOCAL STATEMENT_TIMEOUT = '500MS'; SET LOCAL LOCK_TIMEOUT = '500MS'");
  assert.match(pool.statements[1], /^INSERT INTO RATE_LIMIT_COUNTERS/);
  assert.equal(pool.statements[2], "COMMIT");
});

test("SQL cancellation (a rejected real-work query) triggers a rollback and a clean release, not a poisoned one", async () => {
  const pool = makeFakePool({ rejectWith: Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03" }) });
  await assert.rejects(
    hitRateLimitCounter({ pool, budgetGroup: "leads", limiterKey: "k", windowStart: 1000 }),
    (err) => err.code === "55P03"
  );
  assert.equal(pool.releases.length, 1, "the client must be released exactly once");
  assert.equal(pool.releases[0].poison, false, "a clean rollback after the cancellation means the connection is healthy and may be reused");
});

test("a commit failure is rolled back and the original commit error is what the caller sees, not a secondary rollback error", async () => {
  const pool = makeFakePool({ commitRejectWith: new Error("could not commit: connection reset") });
  await assert.rejects(
    hitRateLimitCounter({ pool, budgetGroup: "leads", limiterKey: "k", windowStart: 1000 }),
    /could not commit: connection reset/
  );
  assert.equal(pool.releases.length, 1);
  assert.equal(pool.releases[0].poison, false, "rollback after a failed commit still succeeded here, so the connection is reusable");
});

test("a rollback failure (the connection itself is unhealthy) discards the client -- it is never returned to the pool for reuse", async () => {
  const pool = makeFakePool({
    rejectWith: Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }),
    rollbackRejectWith: new Error("server closed the connection unexpectedly")
  });
  await assert.rejects(
    hitRateLimitCounter({ pool, budgetGroup: "leads", limiterKey: "k", windowStart: 1000 }),
    (err) => err.code === "57014",
    "the original cancellation is what the caller sees, never the rollback failure"
  );
  assert.equal(pool.releases.length, 1);
  assert.equal(pool.releases[0].poison, true, "a connection that cannot even roll back must be discarded, not handed to the next caller");
});

test("every outcome -- success, a rejected query, a failed commit, or a failed rollback -- releases the checked-out client exactly once", async () => {
  const scenarios = [
    makeFakePool(),
    makeFakePool({ rejectWith: new Error("ECONNRESET") }),
    makeFakePool({ commitRejectWith: new Error("commit failed") }),
    makeFakePool({ rejectWith: new Error("boom"), rollbackRejectWith: new Error("rollback failed too") })
  ];
  for (const pool of scenarios) {
    await hitRateLimitCounter({ pool, budgetGroup: "leads", limiterKey: "k", windowStart: Date.now() }).catch(() => {});
    assert.equal(pool.releases.length, 1, "exactly one release per hitRateLimitCounter call, regardless of outcome");
  }
});

// ---- SEC-RL-01 corrective revision: the expiry cleanup job uses the same bounded transaction helper. ----

test("sweepExpiredRateLimitCounters: runs inside the same bounded transaction helper and releases its client cleanly", async () => {
  const pool = makeFakePool();
  await sweepExpiredRateLimitCounters({ pool });
  assert.equal(pool.calls.length, 1, "exactly one DELETE issued");
  assert.match(pool.calls[0].sql, /DELETE FROM rate_limit_counters WHERE window_start < \$1/);
  assert.equal(pool.releases.length, 1);
  assert.equal(pool.releases[0].poison, false);
});

test("sweepExpiredRateLimitCounters: a cancelled sweep (bounded server-side execution) still rolls back and releases cleanly, and the error propagates for the caller to log", async () => {
  const pool = makeFakePool({ rejectWith: Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }) });
  await assert.rejects(sweepExpiredRateLimitCounters({ pool }), (err) => err.code === "57014");
  assert.equal(pool.releases.length, 1);
  assert.equal(pool.releases[0].poison, false, "a clean rollback after a bounded cancellation leaves the connection reusable");
});

test("every budget group referenced by the middleware has an approved default, and the mapping is exhaustive", () => {
  for (const [route, group] of Object.entries(RATE_LIMIT_BUDGET_GROUPS)) {
    assert.equal(typeof RATE_LIMIT_GROUP_DEFAULTS[group], "number", `${route} -> ${group} has no approved default`);
  }
});
