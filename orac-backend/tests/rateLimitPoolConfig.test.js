import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

// SEC-RL-01 corrective revision (2 December 2026): the dedicated rate-limit pool (src/pool.js's
// `rateLimitPool`) must only ever be constructed when PostgreSQL mode is actually configured
// (DATABASE_URL set) -- never unconditionally, unlike the main `pool`. Because pool.js computes this once
// at module load time, the only reliable way to observe both branches is a fresh process per branch, the
// same pattern tests/security.test.js already uses for validateRuntimeConfig().

function runInFreshProcess(code, env) {
  return spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    env: { ...process.env, ...env },
    encoding: "utf8"
  });
}

test("rateLimitPool is not constructed when DATABASE_URL is unset", () => {
  const r = runInFreshProcess(
    `import { rateLimitPool } from ${JSON.stringify(new URL("../src/pool.js", import.meta.url).href)};
     console.log(JSON.stringify({ isNull: rateLimitPool === null }));`,
    { DATABASE_URL: "" }
  );
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.trim()), { isNull: true });
});

test("rateLimitPool is a real, independent pg.Pool-shaped object when DATABASE_URL is set, distinct from the main pool", () => {
  const r = runInFreshProcess(
    `import { pool, rateLimitPool } from ${JSON.stringify(new URL("../src/pool.js", import.meta.url).href)};
     console.log(JSON.stringify({
       isNull: rateLimitPool === null,
       hasQuery: typeof rateLimitPool?.query === "function",
       isSameObjectAsMainPool: rateLimitPool === pool,
       rateLimitPoolMax: rateLimitPool?.options?.max,
       rateLimitPoolMin: rateLimitPool?.options?.min,
       mainPoolMax: pool.options.max
     }));
     await Promise.all([rateLimitPool.end(), pool.end()]);
     // pool.js registers un-refed keep-alive/cleanup intervals whenever DATABASE_URL is set (pre-existing
     // behaviour, correct for a long-running server, irrelevant here) -- exit explicitly so this throwaway
     // child process does not hang on them.
     process.exit(0);`,
    { DATABASE_URL: "postgres://postgres@127.0.0.1:1/unreachable-synthetic-db" }
  );
  assert.equal(r.status, 0, r.stderr);
  const parsed = JSON.parse(r.stdout.trim());
  assert.equal(parsed.isNull, false);
  assert.equal(parsed.hasQuery, true);
  assert.equal(parsed.isSameObjectAsMainPool, false, "the dedicated pool must never be the same object as the main pool");
  assert.equal(parsed.rateLimitPoolMax, 2, "the containment ceiling constant must be 2 by default");
  assert.equal(parsed.rateLimitPoolMin, 1, "retain one established client between public requests");
  assert.notEqual(parsed.mainPoolMax, parsed.rateLimitPoolMax, "control: the main pool's own size (5) is unrelated to the containment ceiling");
});

test("an idle rate-limit client error is handled without exposing driver details", () => {
  const result = runInFreshProcess(
    `import { rateLimitPool } from ${JSON.stringify(new URL("../src/pool.js", import.meta.url).href)};
     rateLimitPool.emit("error", new Error("synthetic private driver details"));
     await rateLimitPool.end();
     process.exit(0);`,
    { DATABASE_URL: "postgres://postgres@127.0.0.1:1/unreachable-synthetic-db" }
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Unexpected error on idle rate-limit database client/);
  assert.doesNotMatch(result.stderr, /synthetic private driver details/);
});

test("RATE_LIMIT_POOL_MAX_CONNECTIONS and RATE_LIMIT_QUERY_TIMEOUT_MS are the approved, exported constants", async () => {
  const { RATE_LIMIT_POOL_MAX_CONNECTIONS, RATE_LIMIT_QUERY_TIMEOUT_MS } = await import("../src/pool.js");
  assert.equal(RATE_LIMIT_POOL_MAX_CONNECTIONS, 2);
  assert.equal(RATE_LIMIT_QUERY_TIMEOUT_MS, 500);
});

test("closeRateLimitPool() is a no-op (does not throw) when DATABASE_URL is unset and there is no pool to close", () => {
  const r = runInFreshProcess(
    `import { closeRateLimitPool } from ${JSON.stringify(new URL("../src/pool.js", import.meta.url).href)};
     await closeRateLimitPool();
     console.log("ok");`,
    { DATABASE_URL: "" }
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "ok");
});
