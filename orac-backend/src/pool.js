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

// The approved 500ms deadline (decision 7). Set as BOTH statement_timeout and lock_timeout -- sent as
// PostgreSQL session start-up parameters (see pg's Client#getStartupConf), so the SERVER itself cancels a
// query that exceeds either limit (SQLSTATE 55P03 lock_not_available / 57014 query_canceled) and releases
// the connection back to this pool -- real server-side enforcement, confirmed against the installed pg
// version by reading its source (pg/lib/client.js, pg/lib/connection-parameters.js), not merely abandoning
// the JavaScript promise. lock_timeout specifically bounds how long a query may wait to acquire the row
// lock (the dominant risk here); statement_timeout is a backstop covering the query's total execution time
// for any other reason. hitRateLimitCounter()'s own Promise.race below is kept as a second, independent
// backstop -- not the sole mechanism -- per the decision record's recommendation.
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

// Atomic shared increment: INSERT ... ON CONFLICT ... DO UPDATE is row-level atomic in PostgreSQL, so two
// concurrent callers against the same (budget_group, limiter_key, window_start) -- whether two requests on
// one machine or two different Fly machines -- serialise correctly on that one row. No application-level
// locking is needed for multi-machine correctness; it falls out of the database's own guarantee. Takes the
// pool/client to query as an explicit parameter (never closes over a singleton) so the same function can be
// exercised against the dedicated rateLimitPool in production, or against independent pools in tests.
export async function hitRateLimitCounter({ pool: targetPool, budgetGroup, limiterKey, windowStart, timeoutMs = RATE_LIMIT_QUERY_TIMEOUT_MS }) {
  const queryPromise = targetPool.query(
    `INSERT INTO rate_limit_counters (budget_group, limiter_key, window_start, count, updated_at)
     VALUES ($1, $2, $3, 1, now())
     ON CONFLICT (budget_group, limiter_key, window_start)
     DO UPDATE SET count = rate_limit_counters.count + 1, updated_at = now()
     RETURNING count`,
    [budgetGroup, limiterKey, windowStart]
  );
  let timer;
  const timeoutPromise = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("RATE_LIMIT_QUERY_TIMEOUT")), timeoutMs);
    timer.unref?.();
  });
  try {
    const result = await Promise.race([queryPromise, timeoutPromise]);
    return result.rows[0].count;
  } finally {
    clearTimeout(timer);
  }
}

// Keep-alive ping to prevent Neon cold starts (scales to zero after 5 mins)
if (process.env.DATABASE_URL) {
  setInterval(() => {
    pool.query("SELECT 1").catch(err => console.error("Keep-alive ping failed:", err.message));
  }, 4.5 * 60 * 1000); // 4.5 minutes

  // SEC-RL-01: sweep expired rate-limit windows so the table never grows unbounded. Retention is
  // 2x the longest configured window (today's longest is 15 minutes, so 30 minutes), swept every 10
  // minutes -- never on the request path, so this cannot add latency to any public write. Runs on the
  // dedicated rateLimitPool, not the main pool: this is rate-limit work, and rateLimitPool exists
  // whenever this guard is entered (both are gated on the same DATABASE_URL check).
  const RATE_LIMIT_RETENTION_MS = 30 * 60 * 1000;
  setInterval(() => {
    const cutoff = Date.now() - RATE_LIMIT_RETENTION_MS;
    rateLimitPool.query("DELETE FROM rate_limit_counters WHERE window_start < $1", [cutoff])
      .catch((err) => console.error("Rate limit cleanup failed:", err.message));
  }, 10 * 60 * 1000);
}
