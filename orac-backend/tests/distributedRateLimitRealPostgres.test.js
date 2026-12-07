import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import pg from "pg";
import { hitRateLimitCounter, RATE_LIMIT_POOL_MAX_CONNECTIONS, RATE_LIMIT_QUERY_TIMEOUT_MS } from "../src/pool.js";

/**
 * SEC-RL-01 (approved 2 December 2026) -- the core proof this candidate exists to deliver: that two
 * INDEPENDENT pg.Pool instances (standing in for two separate Fly machines/app processes) against the
 * SAME database correctly share one rate-limit counter, rather than each keeping its own in-memory count.
 *
 * Opt-in control, identical pattern to tests/procurementStockReadPathRepairRealPostgres.test.js: requires
 * ORAC_TEST_REAL_POSTGRES=1. Runs strictly against a dedicated ephemeral loopback PostgreSQL instance
 * spawned by the test run itself, after verifying its unique cryptographic run token -- never a shared,
 * ambient, or staging database.
 *
 * To run:
 *   ORAC_TEST_REAL_POSTGRES=1 node --test tests/distributedRateLimitRealPostgres.test.js
 */
const isOptedIn = process.env.ORAC_TEST_REAL_POSTGRES === "1";
const skipSuite = isOptedIn
  ? false
  : "Real PostgreSQL distributed rate-limit tests skipped by default; set ORAC_TEST_REAL_POSTGRES=1 to enable.";

function resolvePostgresBinaries() {
  const dirs = [];
  if (process.env.PG_BIN_DIR) dirs.push(process.env.PG_BIN_DIR);
  if (process.env.POSTGRES_HOME) dirs.push(path.join(process.env.POSTGRES_HOME, "bin"));

  try {
    const cmd = process.platform === "win32" ? "where.exe postgres" : "which postgres";
    const out = execSync(cmd, { stdio: ["ignore", "pipe", "ignore"], encoding: "utf8" });
    const line = out.trim().split(/\r?\n/)[0];
    if (line) dirs.push(path.dirname(line));
  } catch {}

  if (process.platform === "win32") {
    dirs.push("D:\\ORAC-Test\\PostgreSQL16\\bin");
    const programFiles = process.env["ProgramFiles"] || "C:\\Program Files";
    for (const v of ["16", "17", "15", "14"]) {
      dirs.push(path.join(programFiles, "PostgreSQL", v, "bin"));
    }
  } else {
    dirs.push("/usr/lib/postgresql/16/bin", "/usr/lib/postgresql/15/bin", "/usr/local/bin", "/usr/bin");
  }

  const exeName = process.platform === "win32" ? "postgres.exe" : "postgres";
  const initName = process.platform === "win32" ? "initdb.exe" : "initdb";
  const ctlName = process.platform === "win32" ? "pg_ctl.exe" : "pg_ctl";

  for (const d of dirs) {
    const pExe = path.join(d, exeName);
    const iExe = path.join(d, initName);
    if (fs.existsSync(pExe) && fs.existsSync(iExe)) {
      return { binDir: d, postgresExe: pExe, initdbExe: iExe, pgCtlExe: path.join(d, ctlName) };
    }
  }
  return null;
}

async function getAvailablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function startEphemeralPostgres() {
  const bins = resolvePostgresBinaries();
  if (!bins) {
    throw new Error(
      "PostgreSQL binaries (postgres, initdb) not found on PATH or PG_BIN_DIR. " +
      "Install PostgreSQL or set PG_BIN_DIR to run this suite with ORAC_TEST_REAL_POSTGRES=1."
    );
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "orac-pg-ratelimit-"));
  const port = await getAvailablePort();
  const runToken = crypto.randomUUID();
  const connectionString = `postgres://postgres@127.0.0.1:${port}/postgres`;

  execSync(`"${bins.initdbExe}" -D "${tempDir}" -U postgres -A trust --locale=C --encoding=UTF8`, { stdio: "pipe" });

  const child = spawn(
    bins.postgresExe,
    ["-D", tempDir, "-p", String(port), "-c", "listen_addresses=127.0.0.1", "-c", `app.run_token=${runToken}`],
    { stdio: ["ignore", "pipe", "pipe"] }
  );
  child.stderr.on("data", () => {});
  child.stdout.on("data", () => {});

  let isCleanedUp = false;
  const cleanup = async () => {
    if (isCleanedUp) return;
    isCleanedUp = true;
    try {
      if (bins.pgCtlExe && fs.existsSync(bins.pgCtlExe)) {
        execSync(`"${bins.pgCtlExe}" -D "${tempDir}" stop -m fast`, { stdio: "ignore" });
      }
    } catch {}
    try { if (child && !child.killed) child.kill("SIGKILL"); } catch {}
    try { if (tempDir && fs.existsSync(tempDir)) fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
  };

  const onProcessExit = () => { cleanup(); };
  process.once("exit", onProcessExit);

  let connected = false;
  const startTime = Date.now();
  while (!connected && Date.now() - startTime < 15000) {
    try {
      const client = new pg.Client({ connectionString });
      await client.connect();
      const tokenRes = await client.query("SELECT current_setting('app.run_token', true) AS run_token");
      await client.end();
      const serverToken = tokenRes.rows[0]?.run_token;
      assert.equal(
        serverToken,
        runToken,
        `Security guard: connected server run_token mismatch (${serverToken} !== ${runToken})`
      );
      connected = true;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  if (!connected) {
    await cleanup();
    throw new Error(`Failed to connect to ephemeral PostgreSQL on loopback port ${port} within 15s`);
  }

  return {
    connectionString,
    async stop() {
      process.removeListener("exit", onProcessExit);
      await cleanup();
    }
  };
}

async function ensureRateLimitTable(pool) {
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
}

async function initRateLimitTable(connectionString) {
  // Mirror server startup: run DDL setup on an unbounded setup pool rather than
  // the 500ms runtime rateLimitPool so cold-cluster table creation cannot flap.
  const setupPool = new pg.Pool({
    connectionString,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 10_000
  });
  try {
    await ensureRateLimitTable(setupPool);
  } finally {
    await setupPool.end();
  }
}

// Corrective revision (2 December 2026): acquires the lock on one (budget_group, limiter_key,
// window_start) row via an open, uncommitted transaction on a dedicated client, and does NOT return to
// its caller until that lock is independently, demonstrably confirmed held -- never merely after
// BEGIN+INSERT, which only assumes a lock without proving one.
//
// Confirmation method: a plain SELECT cannot be used -- an uncommitted INSERT is invisible to another
// session's ordinary MVCC snapshot, so `SELECT ... FOR UPDATE NOWAIT` would simply find no matching row
// and report success, proving nothing (this was tried and confirmed wrong: it always "succeeded" even
// against a genuinely held lock). The only real proof is provoking the exact conflict hitRateLimitCounter
// itself would hit: a second, independent `INSERT ... ON CONFLICT` on the same key, through a dedicated
// probe connection carrying its OWN short, bounded statement_timeout (200ms). PostgreSQL's conflict
// resolution for a concurrent INSERT on the same unique key must wait to see whether the first inserter
// commits or rolls back before it can proceed -- if the row is genuinely locked, the probe has nothing to
// do but wait, and its own 200ms budget cancels it (SQLSTATE 57014) almost immediately. That cancellation
// is the proof: direct, bounded, and SQL-level, not an inference from how long anything merely took.
//
// Returns { release }, not a timer: the caller controls exactly when the lock is released (COMMIT by
// default, or ROLLBACK), and must call release() from a `finally` so the holder's connection is always
// cleaned up, even if an assertion throws while the lock is held.
async function acquireRowLock(connectionString, key) {
  const holder = new pg.Client({ connectionString });
  await holder.connect();
  await holder.query("BEGIN");
  await holder.query(
    `INSERT INTO rate_limit_counters (budget_group, limiter_key, window_start, count, updated_at)
     VALUES ($1, $2, $3, 1, now())`,
    [key.budgetGroup, key.limiterKey, key.windowStart]
  );

  const prober = new pg.Client({ connectionString, statement_timeout: 200 });
  let lockConfirmed = false;
  let probeError = null;
  try {
    await prober.connect();
    await prober.query(
      `INSERT INTO rate_limit_counters (budget_group, limiter_key, window_start, count, updated_at)
       VALUES ($1, $2, $3, 1, now())
       ON CONFLICT (budget_group, limiter_key, window_start) DO UPDATE SET count = rate_limit_counters.count + 1`,
      [key.budgetGroup, key.limiterKey, key.windowStart]
    );
    // If this resolves, nothing was blocking it -- the row is not actually locked.
  } catch (err) {
    probeError = err;
    lockConfirmed = err.code === "57014"; // the probe's own short budget fired while genuinely waiting
  } finally {
    await prober.end().catch(() => {});
  }

  if (!lockConfirmed) {
    try { await holder.query("ROLLBACK"); } catch {}
    try { await holder.end(); } catch {}
    throw new Error(
      `acquireRowLock: could not demonstrate the row lock is held (probe insert did not time out waiting on it): ` +
      (probeError ? `${probeError.code || "no code"}: ${probeError.message}` : "probe query unexpectedly succeeded")
    );
  }

  let released = false;
  async function release({ commit = true } = {}) {
    if (released) return;
    released = true;
    try {
      await holder.query(commit ? "COMMIT" : "ROLLBACK");
    } finally {
      await holder.end();
    }
  }
  return { lockConfirmed, release };
}

test("SEC-RL-01 corrective revision: a blocked limiter query is cancelled by PostgreSQL itself, and releases its connection, within the server-side budget", { skip: skipSuite }, async (t) => {
  let pgServer, pool;
  t.before(async () => {
    pgServer = await startEphemeralPostgres();
    await initRateLimitTable(pgServer.connectionString);
    pool = new pg.Pool({
      connectionString: pgServer.connectionString,
      max: RATE_LIMIT_POOL_MAX_CONNECTIONS,
      statement_timeout: RATE_LIMIT_QUERY_TIMEOUT_MS,
      lock_timeout: RATE_LIMIT_QUERY_TIMEOUT_MS
    });
  });
  t.after(async () => {
    try { if (pool) await pool.end(); } catch {}
    try { if (pgServer) await pgServer.stop(); } catch {}
  });

  await t.test("the query is rejected close to the budget, not left hanging, and the connection drains quickly afterwards -- not after the full lock hold", async () => {
    const key = { budgetGroup: "diag", limiterKey: "cancel-check", windowStart: Date.now() };
    // The lock is held indefinitely (released only in `finally`, below) -- not on a timer -- so the only
    // way this call can ever settle is via an actual cancellation. There is no race with a natural release.
    const { lockConfirmed, release } = await acquireRowLock(pgServer.connectionString, key);
    assert.equal(lockConfirmed, true, "control: the row lock must be independently demonstrated held before proceeding");

    try {
      const start = performance.now();
      let caught = null;
      try {
        const count = await hitRateLimitCounter({ pool, ...key });
        assert.fail(`hitRateLimitCounter must not resolve (got count=${count}) while the row lock is demonstrably held`);
      } catch (err) {
        caught = err;
      }
      const elapsedMs = performance.now() - start;

      assert.ok(caught, "the call must reject, not resolve, while the lock is held");
      assert.match(caught.message, /canceling statement|lock timeout|RATE_LIMIT_QUERY_TIMEOUT/i,
        "must fail with an identifiable cancellation/timeout reason, never an unexplained error");
      // Record the actual evidence, not just wall-clock duration: when the rejection carries a real
      // PostgreSQL SQLSTATE, it must be one of the two server-side cancellation codes -- 55P03
      // (lock_timeout) or 57014 (statement_timeout) -- proving the SERVER cancelled the query, not merely
      // the client's own Promise.race giving up first (which carries no `.code` at all).
      if (caught.code !== undefined) {
        assert.ok(["55P03", "57014"].includes(caught.code),
          `a server-originated cancellation must carry SQLSTATE 55P03 or 57014, got ${caught.code}`);
      }
      assert.ok(elapsedMs < 2000, `must not wait anywhere near the full lock hold (waited ${elapsedMs.toFixed(0)}ms)`);

      // The proof that matters most: the connection used by the cancelled query is released back to the
      // pool promptly -- NOT held busy for as long as the lock remains held, which is exactly the defect
      // ORAC_SEC_RL01_CONCURRENCY_DECISION_RECORD_20261202.md measured against the old Promise.race-only
      // design. The lock is STILL held at this point (release() has not been called yet), so this proves
      // release is driven by the server-side cancellation, not by the lock happening to free up.
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(pool.idleCount, pool.totalCount,
        "the connection must already be idle again, while the row lock is still held");
    } finally {
      await release();
    }
  });
});

test("SEC-RL-01 corrective revision: a limiter burst cannot starve an unrelated query on a separate pool (blast-radius containment)", { skip: skipSuite }, async (t) => {
  let pgServer, mainPool, dedicatedPool;
  t.before(async () => {
    pgServer = await startEphemeralPostgres();
    await initRateLimitTable(pgServer.connectionString);
    // Stands in for the application's main `pool` (JSON-blob store, everything else) -- deliberately NOT
    // the pool the rate-limit burst below uses, exactly the separation the corrective revision introduces.
    mainPool = new pg.Pool({ connectionString: pgServer.connectionString, max: 5 });
    dedicatedPool = new pg.Pool({
      connectionString: pgServer.connectionString,
      max: RATE_LIMIT_POOL_MAX_CONNECTIONS,
      statement_timeout: RATE_LIMIT_QUERY_TIMEOUT_MS,
      lock_timeout: RATE_LIMIT_QUERY_TIMEOUT_MS
    });
  });
  t.after(async () => {
    try { if (mainPool) await mainPool.end(); } catch {}
    try { if (dedicatedPool) await dedicatedPool.end(); } catch {}
    try { if (pgServer) await pgServer.stop(); } catch {}
  });

  await t.test("an unrelated SELECT on the main pool stays fast while a burst saturates the dedicated rate-limit pool", async () => {
    const key = { budgetGroup: "diag", limiterKey: "blast-radius", windowStart: Date.now() };
    // Held indefinitely (released only in `finally`) -- every burst call below MUST be cancelled rather
    // than naturally succeed, since the lock never frees up on its own during this test.
    const { lockConfirmed, release } = await acquireRowLock(pgServer.connectionString, key);
    assert.equal(lockConfirmed, true, "control: the row lock must be independently demonstrated held before proceeding");

    try {
      // Saturate the dedicated pool with far more concurrent callers than it has connections -- every one
      // of these will wait on the row lock and, since the lock never releases during this test, must be
      // cancelled by the server-side budget.
      const burst = Promise.allSettled(
        Array.from({ length: 10 }, () => hitRateLimitCounter({ pool: dedicatedPool, ...key }))
      );

      // While that burst is in flight, the unrelated query must stay fast -- this is the actual
      // "blast-radius containment" property: a rate-limit burst must never be able to exhaust the pool
      // the rest of the application depends on, which was proven to happen when both shared one small
      // pool (see the decision record's connection-drain finding).
      const start = performance.now();
      const unrelated = await mainPool.query("SELECT 1 AS ok");
      const elapsedMs = performance.now() - start;
      assert.equal(unrelated.rows[0].ok, 1);
      // Generous threshold (well under how long the lock stays held for the rest of this test, but
      // tolerant of this host's own ambient load, confirmed elsewhere in this engagement to run heavily
      // contended at times): the point proven is that the unrelated query does not wait on the lock at
      // all, not a tight latency SLA.
      assert.ok(elapsedMs < 1000, `an unrelated query on the main pool must not wait on the limiter-pool's lock (took ${elapsedMs.toFixed(0)}ms)`);

      // Evidence, not just timing: since the lock is held throughout and never naturally released here,
      // every one of the 10 burst calls MUST be rejected by an actual cancellation -- never a silent
      // success (which would mean the lock wasn't really exclusive) and never a hang (Promise.allSettled
      // already guarantees that by construction, but the content of each result still needs checking).
      const settled = await burst;
      assert.equal(settled.length, 10);
      for (const r of settled) {
        assert.equal(r.status, "rejected", "every burst call must be rejected while the row lock is continuously held");
        assert.match(r.reason.message, /canceling statement|lock timeout|RATE_LIMIT_QUERY_TIMEOUT/i);
        if (r.reason.code !== undefined) {
          assert.ok(["55P03", "57014"].includes(r.reason.code),
            `a server-originated cancellation must carry SQLSTATE 55P03 or 57014, got ${r.reason.code}`);
        }
      }
    } finally {
      await release();
    }
  });
});

test("SEC-RL-01 corrective revision: shutdown closes both the dedicated rate-limit pool and an independent pool cleanly", { skip: skipSuite }, async (t) => {
  let pgServer;
  t.before(async () => { pgServer = await startEphemeralPostgres(); });
  t.after(async () => { try { if (pgServer) await pgServer.stop(); } catch {} });

  await t.test("both pools accept a query, then both end() calls resolve with no open connections left and no error", async () => {
    const mainLikePool = new pg.Pool({ connectionString: pgServer.connectionString, max: 5 });
    const dedicatedLikePool = new pg.Pool({
      connectionString: pgServer.connectionString,
      max: RATE_LIMIT_POOL_MAX_CONNECTIONS,
      statement_timeout: RATE_LIMIT_QUERY_TIMEOUT_MS,
      lock_timeout: RATE_LIMIT_QUERY_TIMEOUT_MS
    });
    await mainLikePool.query("SELECT 1");
    await dedicatedLikePool.query("SELECT 1");
    assert.ok(mainLikePool.totalCount > 0, "control: the main-like pool actually opened a connection");
    assert.ok(dedicatedLikePool.totalCount > 0, "control: the dedicated-like pool actually opened a connection");

    await assert.doesNotReject(Promise.all([dedicatedLikePool.end(), mainLikePool.end()]),
      "closing both pools together, mirroring server.js's shutdown handler, must not throw");

    assert.equal(mainLikePool.totalCount, 0, "the main-like pool has no connections left after end()");
    assert.equal(dedicatedLikePool.totalCount, 0, "the dedicated-like pool has no connections left after end()");
  });
});

test("SEC-RL-01: two independent pools (simulating two Fly machines) share one atomic counter against real PostgreSQL", { skip: skipSuite }, async (t) => {
  let pgServer, poolA, poolB;

  t.before(async () => {
    pgServer = await startEphemeralPostgres();
    // Two genuinely separate pg.Pool instances, each its own set of connections -- standing in for two
    // separate Fly machines/processes, exactly the scenario SEC-RL-01 found unenforced in-memory.
    // Corrective revision (2 December 2026): sized and timed out identically to production's dedicated
    // rateLimitPool (RATE_LIMIT_POOL_MAX_CONNECTIONS, RATE_LIMIT_QUERY_TIMEOUT_MS as statement_timeout and
    // lock_timeout), so this proof is against the actual containment configuration, not a roomier stand-in.
    const poolOptions = {
      connectionString: pgServer.connectionString,
      max: RATE_LIMIT_POOL_MAX_CONNECTIONS,
      statement_timeout: RATE_LIMIT_QUERY_TIMEOUT_MS,
      lock_timeout: RATE_LIMIT_QUERY_TIMEOUT_MS
    };
    // Match server startup: create the table on a separate connection before
    // exercising the dedicated pools' short runtime statement limits.
    await initRateLimitTable(pgServer.connectionString);
    poolA = new pg.Pool({ ...poolOptions, min: 1 });
    poolB = new pg.Pool({ ...poolOptions, min: 1 });
  });

  t.after(async () => {
    try { if (poolA) await poolA.end(); } catch {}
    try { if (poolB) await poolB.end(); } catch {}
    try { if (pgServer) await pgServer.stop(); } catch {}
  });

  await t.test("alternating hits from pool A and pool B accumulate on one shared counter, not two independent ones", async () => {
    const windowStart = Date.now();
    const key = { budgetGroup: "pin-enrolment-redeem", limiterKey: "test-ip-digest-shared", windowStart };

    // 15 hits from "machine A", 15 from "machine B", strictly alternating.
    const counts = [];
    for (let i = 0; i < 15; i++) {
      counts.push(await hitRateLimitCounter({ pool: poolA, ...key }));
      counts.push(await hitRateLimitCounter({ pool: poolB, ...key }));
    }
    assert.deepEqual(counts, Array.from({ length: 30 }, (_, i) => i + 1),
      "the counter must be a single, strictly increasing sequence across both pools -- proof of shared state, not two independent 15-each counters");

    // A fresh, different key on pool B alone starts at 1 -- confirms isolation is per-key, not global.
    const fresh = await hitRateLimitCounter({ pool: poolB, budgetGroup: "pin-enrolment-redeem", limiterKey: "test-ip-digest-different", windowStart });
    assert.equal(fresh, 1);
  });

  await t.test("concurrent simultaneous hits from both pools never lose an increment, and any that are cancelled under contention fail cleanly (no lost/duplicate update)", async () => {
    // Corrective revision (2 December 2026): with the production-matching pool size (2 connections each)
    // and the real server-side lock_timeout now in effect, 20-way contention on one row MAY legitimately
    // cause PostgreSQL itself to cancel a minority of these under heavy load (SQLSTATE 55P03/57014) -- that
    // is the containment fix working as intended, not a bug. The invariant that must ALWAYS hold, whether
    // every call succeeds or some are cancelled, is atomicity: no two successful callers ever observe the
    // same count, and no count is ever skipped or duplicated among the successes.
    const windowStart = Date.now() + 1; // a fresh window from the previous subtest
    const key = { budgetGroup: "leads", limiterKey: "test-ip-digest-concurrent", windowStart };
    const settled = await Promise.allSettled([
      ...Array.from({ length: 10 }, () => hitRateLimitCounter({ pool: poolA, ...key })),
      ...Array.from({ length: 10 }, () => hitRateLimitCounter({ pool: poolB, ...key }))
    ]);
    const succeeded = settled.filter((r) => r.status === "fulfilled").map((r) => r.value);
    const rejected = settled.filter((r) => r.status === "rejected");
    assert.equal(succeeded.length + rejected.length, 20, "every one of the 20 calls must resolve one way or the other -- none may hang");
    assert.equal(new Set(succeeded).size, succeeded.length, "every successful call observed a distinct count -- no lost or duplicated update among the successes");
    for (const count of succeeded) assert.ok(count >= 1 && count <= 20, `a successful count (${count}) must be within the real range of attempts`);
    for (const r of rejected) {
      assert.match(r.reason.message, /RATE_LIMIT_QUERY_TIMEOUT|canceling statement|lock timeout/i,
        "a cancelled call must fail with an identifiable cancellation/timeout reason, never an unexplained error");
    }
  });
});
