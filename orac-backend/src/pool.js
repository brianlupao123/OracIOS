import pg from "pg";
import { config } from "./config.js";
import { secureConnectionString } from "./dbUrl.js";
import { shouldKeepDatabaseAlive } from "./databaseBackgroundPolicy.js";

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

// Above the 10 s server-side statement_timeout used for locked reads, so a
// healthy but slow statement still gets PostgreSQL's own clearer error first.
export const MAIN_QUERY_TIMEOUT_MS = 30_000;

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
  idleTimeoutMillis: 30000,
  // Client-side ceiling. The server-side statement_timeout cannot fire when the
  // connection itself has died (for example, a pooler closes it mid-request); the
  // query would then wait forever while holding the store's write lock, and every
  // later save would queue behind it (seen on staging, 14 December 2026).
  query_timeout: MAIN_QUERY_TIMEOUT_MS
});

// Without this, an idle pooled client that Neon's own pooler already closed
// underneath it (maintenance, failover, its own idle recycling) is an
// unhandled 'error' event on the pool instead of an attributable log line.
pool.on("error", (err) => {
  console.error("Unexpected error on idle main database client:", err.message);
});

// Staging logs (4 December, 10:07-10:57 CAT) show repeated
// "Connection terminated due to connection timeout" / "Connection terminated
// unexpectedly" from postgresStore.js's connect() calls: an idle pooled
// client the server already closed, surfaced to whichever caller happened to
// be checking out a connection when pg-pool noticed. A fresh connect() right
// after succeeds, so one bounded retry resolves it without a user-visible
// 500 -- never for other error classes (auth, bad config), which should
// still fail immediately.
const TRANSIENT_CONNECT_ERROR = /Connection terminated/i;

export async function connectWithRetry(databasePool, { attempts = 2, delayMs = 150 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await databasePool.connect();
    } catch (error) {
      lastError = error;
      if (attempt === attempts || !TRANSIENT_CONNECT_ERROR.test(error?.message || "")) throw error;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

// Run this once at startup to ensure the table exists
export async function ensureTableExists(target = pool) {
  await target.query(`
    CREATE TABLE IF NOT EXISTS store (
      id TEXT PRIMARY KEY,
      data JSONB NOT NULL
    );
  `);
  // Signed paper files (additive). The bytes stay out of the JSONB record, which PostgreSQL limits to 256 MB.
  // The details are in the record's paper_files list. A backup must include both tables.
  await target.query(`
    CREATE TABLE IF NOT EXISTS stored_files (
      id          TEXT PRIMARY KEY,
      sha256      TEXT NOT NULL,
      mime_type   TEXT NOT NULL,
      content     BYTEA NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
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
// A caller deadline alone does not interrupt a database operation. Sharing a
// small pool with the rest of the app allowed limiter contention to starve
// unrelated database requests.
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
// Bound setup, the counter exchange and COMMIT separately from PostgreSQL's
// per-statement execution limit. Staging saw 832 ms of setup and another 669 ms
// waiting on the counter, before it could send COMMIT.
const RATE_LIMIT_TRANSACTION_TIMEOUT_MS = 2500;

export const rateLimitPool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: secureConnectionString(process.env.DATABASE_URL),
      ...(process.env.PGPASSWORD ? { password: process.env.PGPASSWORD } : {}),
      ssl: sslConfig(process.env.DATABASE_URL),
      max: RATE_LIMIT_POOL_MAX_CONNECTIONS,
      // Retain one healthy client after first use. A stale or failed client can
      // still be discarded, and the pool does not open a connection at import.
      min: 1,
      connectionTimeoutMillis: 10000,
      idleTimeoutMillis: 30000,
      statement_timeout: RATE_LIMIT_QUERY_TIMEOUT_MS,
      lock_timeout: RATE_LIMIT_QUERY_TIMEOUT_MS
    })
  : null;

// pg-pool removes the failed idle client before emitting this event.
// Handle it so an idle rate-limit connection cannot terminate the API.
rateLimitPool?.on("error", () => {
  console.error("Unexpected error on idle rate-limit database client.");
});

// Closes only the dedicated rate-limit pool; called from server.js on SIGTERM/SIGINT.
export async function closeRateLimitPool() {
  if (rateLimitPool) await rateLimitPool.end();
}

// Set both limits in the explicit transaction. Sending the setup as one
// simple-protocol query saves two round trips and pins the same backend
// through COMMIT when the connection goes through a transaction pooler.
async function withBoundedTransaction(client, { queryTimeoutMs, transactionTimeoutMs }, work, timing) {
  let released = false;
  let expired = false;
  let timer;
  const timeoutError = new Error("RATE_LIMIT_QUERY_TIMEOUT");
  const releaseOnce = (discard) => {
    if (released) return;
    released = true;
    try { client.release(discard); } catch { /* Do not mask the transaction result. */ }
  };
  const markPhase = (phase) => {
    timing.phase = phase;
    timing.phaseStartedAt = performance.now();
    timing.phaseElapsedMs = null;
  };
  const recordPhaseElapsed = () => {
    timing.phaseElapsedMs = Math.round(performance.now() - timing.phaseStartedAt);
  };

  const transaction = async () => {
    try {
      markPhase("setup");
      await client.query(`BEGIN; SET LOCAL statement_timeout = '${queryTimeoutMs}ms'; SET LOCAL lock_timeout = '${queryTimeoutMs}ms'`);
      if (expired) throw timeoutError;
      timing.setupMs = Math.round(performance.now() - timing.phaseStartedAt);
      markPhase("statement");
      const result = await work(client);
      if (expired) throw timeoutError;
      timing.statementMs = Math.round(performance.now() - timing.phaseStartedAt);
      markPhase("commit");
      await client.query("COMMIT");
      return result;
    } catch (error) {
      if (expired) throw timeoutError;
      recordPhaseElapsed();
      const failedPhase = { ...timing };
      markPhase("rollback");
      try {
        await client.query("ROLLBACK");
      } catch {
        releaseOnce(true);
      }
      if (expired) throw timeoutError;
      Object.assign(timing, failedPhase);
      throw error;
    } finally {
      releaseOnce(false);
    }
  };

  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      expired = true;
      recordPhaseElapsed();
      releaseOnce(true);
      reject(timeoutError);
    }, transactionTimeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([transaction(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function withBoundedTransactionFromPool(targetPool, work, {
  queryTimeoutMs = RATE_LIMIT_QUERY_TIMEOUT_MS,
  transactionTimeoutMs = RATE_LIMIT_TRANSACTION_TIMEOUT_MS,
  timing = {}
} = {}) {
  if (!Number.isSafeInteger(queryTimeoutMs) || queryTimeoutMs <= 0 ||
      !Number.isSafeInteger(transactionTimeoutMs) || transactionTimeoutMs <= 0) {
    throw new RangeError("Invalid rate limit deadline");
  }
  timing.phase = "checkout";
  const startedAt = performance.now();
  let client;
  try {
    client = await targetPool.connect();
  } finally {
    timing.checkoutMs = Math.round(performance.now() - startedAt);
    timing.phaseElapsedMs = timing.checkoutMs;
  }
  return withBoundedTransaction(client, { queryTimeoutMs, transactionTimeoutMs }, work, timing);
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
export async function hitRateLimitCounter({ pool: targetPool, budgetGroup, limiterKey, windowStart, timeoutMs, transactionTimeoutMs, timing }) {
  return withBoundedTransactionFromPool(targetPool, async (c) => {
    const result = await c.query(
      `INSERT INTO rate_limit_counters (budget_group, limiter_key, window_start, count, updated_at)
       VALUES ($1, $2, $3, 1, now())
       ON CONFLICT (budget_group, limiter_key, window_start)
       DO UPDATE SET count = rate_limit_counters.count + 1, updated_at = now()
       RETURNING count`,
      [budgetGroup, limiterKey, windowStart]
    );
    return result.rows[0].count;
  }, { queryTimeoutMs: timeoutMs, transactionTimeoutMs, timing });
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
  return withBoundedTransactionFromPool(targetPool, (client) =>
    client.query("DELETE FROM rate_limit_counters WHERE window_start < $1", [cutoff])
  );
}

// Keep-alive ping to prevent Neon cold starts (scales to zero after 5 mins)
if (process.env.DATABASE_URL) {
  if (shouldKeepDatabaseAlive(process.env)) {
    setInterval(() => {
      pool.query("SELECT 1").catch(err => console.error("Keep-alive ping failed:", err.message));
    }, 4.5 * 60 * 1000); // 4.5 minutes
  }

  // SEC-RL-01: sweep expired rate-limit windows so the table never grows unbounded, swept every 10
  // minutes -- never on the request path, so this cannot add latency to any public write. Runs on the
  // dedicated rateLimitPool, not the main pool, through sweepExpiredRateLimitCounters()'s own bounded
  // transaction (see its definition above) -- rateLimitPool exists whenever this guard is entered (both
  // are gated on the same DATABASE_URL check).
  setInterval(() => {
    sweepExpiredRateLimitCounters().catch((err) => console.error("Rate limit cleanup failed:", err.message));
  }, 10 * 60 * 1000);
}
