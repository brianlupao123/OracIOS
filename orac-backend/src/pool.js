import pg from "pg";
import { config } from "./config.js";
import { secureConnectionString } from "./dbUrl.js";

const { Pool } = pg;

export { secureConnectionString };

/**
 * Determine the SSL configuration for a PostgreSQL connection.
 *
 * SSL is disabled only when ALL of the following are true:
 *   1. The hostname resolves to a local loopback address
 *      (localhost, 127.0.0.1, or ::1).
 *   2. The URL explicitly includes sslmode=disable.
 *
 * Any non-local host — including Neon or any other hosted endpoint —
 * always receives { rejectUnauthorized: true }, even if sslmode=disable
 * appears in the URL.
 *
 * @param {string|undefined} databaseUrl
 * @returns {false | { rejectUnauthorized: true }}
 */
export function sslConfig(databaseUrl) {
  if (!databaseUrl) return { rejectUnauthorized: true };

  let hostname;
  try {
    hostname = new URL(databaseUrl).hostname;
  } catch {
    // Malformed URL — keep TLS on and let node-postgres surface the error.
    return { rejectUnauthorized: true };
  }

  const normalizedHost = hostname ? hostname.replace(/^\[|\]$/g, "") : "";

  const isLocal =
    normalizedHost === "localhost" ||
    normalizedHost === "127.0.0.1" ||
    normalizedHost === "::1";

  const sslDisableRequested = /[?&]sslmode=disable(?:&|$)/i.test(databaseUrl);

  if (isLocal && sslDisableRequested) return false;

  return { rejectUnauthorized: true };
}

export const pool = new Pool({
  connectionString: secureConnectionString(process.env.DATABASE_URL),
  // A separate password is useful for local PostgreSQL passwords containing
  // URL-reserved characters. Hosted deployments continue to use DATABASE_URL.
  ...(process.env.PGPASSWORD ? { password: process.env.PGPASSWORD } : {}),
  // Keep certificate and hostname validation enabled for hosted PostgreSQL.
  // See sslConfig() above for the exact policy; the function is exported
  // so tests can exercise it behaviourally without reading source text.
  ssl: sslConfig(process.env.DATABASE_URL),
  max: 5,
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 30000
});

// Run this once at startup to ensure the table exists
export async function ensureTableExists() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS store (
      id TEXT PRIMARY KEY,
      data JSONB NOT NULL
    );
  `);
}

// SEC-RL-01 (approved 2 December 2026): a dedicated, additive table for the distributed public-write rate
// limiter. Queried directly through a pg.Pool -- in production, the dedicated `rateLimitPool` below, never
// through the JSON-blob `store` table or persistenceMiddleware's global write lock, so this never
// reintroduces the contention rateLimit.js's own limiter is specifically designed to run ahead of. Holds
// only transient counters: no application record, no raw IP, no raw credential, ever.
export async function ensureRateLimitTableExists() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS rate_limit_counters (
      budget_group  TEXT    NOT NULL,
      limiter_key   TEXT    NOT NULL,
      window_start  BIGINT  NOT NULL,
      count         INTEGER NOT NULL DEFAULT 0,
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (budget_group, limiter_key, window_start)
    );
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS rate_limit_counters_window_idx
      ON rate_limit_counters (window_start);
  `);
}

// SEC-RL-01 corrective revision (2 December 2026) -- containment fix. A concurrency diagnosis
// (ORAC_SEC_RL01_CONCURRENCY_DECISION_RECORD_20261202.md) proved directly that hitRateLimitCounter()'s
// client-side timeout below (Promise.race) does NOT cancel the underlying query or release its connection:
// a "timed out" call keeps its connection checked out of whatever pool it used for the query's real
// duration, however long that is. Sharing one small pool between the rate limiter and the rest of the
// application therefore let a burst on ONE counter row exhaust every connection the whole app depends on.
//
// The fix is this SEPARATE, dedicated pool, used ONLY for rate-limit counter queries (hitRateLimitCounter
// and the cleanup sweep below) -- never for the JSON-blob `store` table or anything else. It is created
// only when PostgreSQL mode is actually configured (DATABASE_URL set); `null` otherwise, mirroring the
// guard already used below for the keep-alive ping and the cleanup sweep.
//
// RATE_LIMIT_POOL_MAX_CONNECTIONS is a CONTAINMENT CEILING, not a throughput target: it bounds how many
// connections a rate-limit burst can ever hold at once, so a stuck burst's blast radius is capped at this
// many connections -- never the main pool's, and never more than this many of its own. Reviewed after
// staging load evidence, the same as the approved per-group budgets.
export const RATE_LIMIT_POOL_MAX_CONNECTIONS = 2;

// The approved 500ms deadline (decision 7). Originally set as both statement_timeout and lock_timeout
// PostgreSQL session start-up parameters on the pool below. Kept here (harmless, and effective against a
// direct, non-pooled connection) as defense in depth, but a disposable-Neon compatibility test (2 December
// 2026) proved this specific delivery mechanism is NOT what actually protects a pooled endpoint: Neon's
// pooler silently drops start-up parameters, and the effective values read back as 0 (disabled). The
// mechanism actually relied upon now is the transaction-local `SET LOCAL` in withBoundedTransaction()
// below, independently proven (same compatibility tests) to survive the pooler.
export const RATE_LIMIT_QUERY_TIMEOUT_MS = 500;

export const rateLimitPool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: secureConnectionString(process.env.DATABASE_URL),
      ...(process.env.PGPASSWORD ? { password: process.env.PGPASSWORD } : {}),
      ssl: sslConfig(process.env.DATABASE_URL),
      max: RATE_LIMIT_POOL_MAX_CONNECTIONS,
      connectionTimeoutMillis: 10000,
      idleTimeoutMillis: 30000,
      statement_timeout: RATE_LIMIT_QUERY_TIMEOUT_MS,
      lock_timeout: RATE_LIMIT_QUERY_TIMEOUT_MS
    })
  : null;

// Closes only the dedicated rate-limit pool; called from server.js on SIGTERM/SIGINT.
export async function closeRateLimitPool() {
  if (rateLimitPool) await rateLimitPool.end();
}

// SEC-RL-01 corrective revision (2 December 2026) -- the actual, Neon-pooler-proof enforcement mechanism.
// Checks out ONE client, opens a transaction, sets statement_timeout and lock_timeout LOCAL to that
// transaction only (never session-level, never via pool.on('connect') -- a failed transaction must not
// leave an unexpected GUC behind on a connection the pool may hand to an unrelated caller next), runs
// `work(client)`, and commits. The client is ALWAYS released exactly once, independently of whatever the
// caller's own client-side race (in hitRateLimitCounter, below) is doing -- this function runs to
// completion on its own even if the caller has already stopped waiting on it, so a "timed out" call can
// never leak a checked-out client. On any failure after BEGIN (including a genuine SQL cancellation --
// 55P03 lock_timeout or 57014 statement_timeout -- which aborts the transaction), ROLLBACK is attempted; if
// that itself fails, the connection is treated as unhealthy and discarded (release(true)) rather than
// returned to the pool for reuse. The original error (with its real SQLSTATE) is always rethrown, never
// masked by a secondary rollback failure.
//
// SEC-RL-01 checkout-vs-execution correction (3 December 2026): checkout (targetPool.connect(), in
// withBoundedTransactionFromPool below) is bounded solely by the pool's own connectionTimeoutMillis
// (10s) -- never by boundMs. A diagnosis (this date) proved that racing checkout together with the
// transaction against the same boundMs budget produces a fail-closed 503 on a single, genuinely
// legitimate request whenever the connection happens to be cold (first request after Fly/Neon
// idle-scale-down) -- zero real contention, pure false positive. hitRateLimitCounter() below now checks
// out its client BEFORE starting its race, so only the already-checked-out transaction (BEGIN through
// COMMIT/ROLLBACK) is ever timed against boundMs; this function takes an already-checked-out `client`
// rather than checking one out itself, so it has no opinion on how its caller bounds (or doesn't bound)
// checkout.
async function withBoundedTransaction(client, boundMs, work) {
  let released = false;
  const releaseOnce = (poison) => {
    if (released) return;
    released = true;
    try { client.release(poison); } catch { /* releasing is best-effort; never let it mask the real error */ }
  };
  try {
    await client.query("BEGIN");
    await client.query(`SET LOCAL statement_timeout = '${boundMs}ms'`);
    await client.query(`SET LOCAL lock_timeout = '${boundMs}ms'`);
    const result = await work(client);
    await client.query("COMMIT");
    releaseOnce(false);
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
      releaseOnce(false);
    } catch {
      releaseOnce(true);
    }
    throw err;
  }
}

// Checks out a client (expiry/failure: nothing checked out, propagates as-is) and runs it through
// withBoundedTransaction() above. Used by callers (sweepExpiredRateLimitCounters) that do not race
// checkout+transaction against a client-side timer at all.
async function withBoundedTransactionFromPool(targetPool, boundMs, work) {
  const client = await targetPool.connect();
  return withBoundedTransaction(client, boundMs, work);
}

// Atomic shared increment: INSERT ... ON CONFLICT ... DO UPDATE is row-level atomic in PostgreSQL, so two
// concurrent callers against the same (budget_group, limiter_key, window_start) -- whether two requests on
// one machine or two different Fly machines -- serialise correctly on that one row. No application-level
// locking is needed for multi-machine correctness; it falls out of the database's own guarantee. Takes the
// pool to query as an explicit parameter (never closes over a singleton), and must be an object exposing
// `.connect()` (a real pg.Pool, or anything duck-typed the same way) -- withBoundedTransaction() above
// checks out its own client and manages its own transaction, so a bare `.query()`-only object is no longer
// sufficient (a prior revision's contract; tests/distributedRateLimit.test.js's fake pool was updated to
// match).
export async function hitRateLimitCounter({ pool: targetPool, budgetGroup, limiterKey, windowStart, timeoutMs = RATE_LIMIT_QUERY_TIMEOUT_MS }) {
  const client = await targetPool.connect(); // checkout: bounded only by the pool's own connectionTimeoutMillis, never by timeoutMs

  const transactionWork = withBoundedTransaction(client, timeoutMs, async (c) => {
    const result = await c.query(
      `INSERT INTO rate_limit_counters (budget_group, limiter_key, window_start, count, updated_at)
       VALUES ($1, $2, $3, 1, now())
       ON CONFLICT (budget_group, limiter_key, window_start)
       DO UPDATE SET count = rate_limit_counters.count + 1, updated_at = now()
       RETURNING count`,
      [budgetGroup, limiterKey, windowStart]
    );
    return result.rows[0].count;
  });

  let timer;
  const timeoutPromise = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("RATE_LIMIT_QUERY_TIMEOUT")), timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([transactionWork, timeoutPromise]);
  } finally {
    clearTimeout(timer);
  }
}

// Sweeps expired rate-limit windows so the table never grows unbounded, through the same bounded,
// Neon-pooler-proof transaction helper as hitRateLimitCounter() -- this background job gets the identical
// server-side execution bound (RATE_LIMIT_QUERY_TIMEOUT_MS) rather than running unbounded. A sweep that
// exceeds it is cancelled and logged; the next scheduled sweep (10 minutes later) picks up where it left
// off, since the DELETE's WHERE clause is itself idempotent.
// Takes `pool` as an explicit, optional parameter (defaulting to the real singleton) so a test can
// exercise it against an independent fake/real pool, the same convention as hitRateLimitCounter().
export async function sweepExpiredRateLimitCounters({ pool: targetPool = rateLimitPool } = {}) {
  const RATE_LIMIT_RETENTION_MS = 30 * 60 * 1000; // 2x the longest configured window (15 minutes)
  const cutoff = Date.now() - RATE_LIMIT_RETENTION_MS;
  return withBoundedTransactionFromPool(targetPool, RATE_LIMIT_QUERY_TIMEOUT_MS, (client) =>
    client.query("DELETE FROM rate_limit_counters WHERE window_start < $1", [cutoff])
  );
}

// Keep-alive ping to prevent Neon cold starts (scales to zero after 5 mins)
if (process.env.DATABASE_URL) {
  setInterval(() => {
    pool.query("SELECT 1").catch(err => console.error("Keep-alive ping failed:", err.message));
  }, 4.5 * 60 * 1000); // 4.5 minutes

  // SEC-RL-01: sweep expired rate-limit windows so the table never grows unbounded, swept every 10
  // minutes -- never on the request path, so this cannot add latency to any public write. Runs on the
  // dedicated rateLimitPool, not the main pool, through sweepExpiredRateLimitCounters()'s own bounded
  // transaction (see its definition above) -- rateLimitPool exists whenever this guard is entered (both
  // are gated on the same DATABASE_URL check).
  setInterval(() => {
    sweepExpiredRateLimitCounters().catch((err) => console.error("Rate limit cleanup failed:", err.message));
  }, 10 * 60 * 1000);
}
