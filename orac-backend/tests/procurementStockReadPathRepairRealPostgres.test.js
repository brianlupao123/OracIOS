import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import express from "express";
import router from "../src/router.js";
import { createStore as createPostgresStore } from "../src/postgresStore.js";
import { persistenceMiddleware } from "../src/persistenceMiddleware.js";
import { generateToken } from "../src/middleware/auth.js";

/**
 * Opt-in control, identical pattern to tests/bookingConversionRealPostgres.test.js:
 * This suite requires ORAC_TEST_REAL_POSTGRES=1 to execute.
 * It does NOT support connecting to an externally supplied database URL, staging,
 * or production — it runs strictly against a dedicated ephemeral loopback
 * PostgreSQL instance spawned by the test run itself, after verifying its unique
 * cryptographic run token.
 *
 * To run:
 *   ORAC_TEST_REAL_POSTGRES=1 node --test tests/procurementStockReadPathRepairRealPostgres.test.js
 *
 * Proves the exact path PROC-01 was reported broken on: a real request-scoped
 * req.db populated by the real persistenceMiddleware against real PostgreSQL,
 * not an in-memory mock passed directly to a controller function.
 */
const isOptedIn = process.env.ORAC_TEST_REAL_POSTGRES === "1";

const skipSuite = isOptedIn
  ? false
  : "Real PostgreSQL procurement stock read-path tests skipped by default; set ORAC_TEST_REAL_POSTGRES=1 to enable.";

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

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "orac-pg-proc-"));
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
    port,
    async stop() {
      process.removeListener("exit", onProcessExit);
      await cleanup();
    }
  };
}

function makeInitialDb() {
  const admin = { id: "u-admin", role: "Admin", name: "Admin ORAC", is_active: true };
  const ops = { id: "u-ops", role: "Operations", name: "Operations ORAC", is_active: true };
  const proc = { id: "u-proc", role: "Procurement & Stores", name: "Procurement ORAC", is_active: true };

  const supplier = { id: "sup-1", name: "Supplier One", is_active: true, lead_time_days: 5 };
  const stockItem = {
    id: "si-1", item_code: "ITEM-01", item_name: "Lining Rubber",
    quantity_on_hand: 5, reorder_level: 20, unit_of_measure: "m", supplier_id: "sup-1"
  };
  const reorderAlert = {
    id: "ra-1", stock_item_id: "si-1", status: "open", urgency: "critical",
    quantity_on_hand: 5, reorder_level: 20
  };

  return {
    users: [admin, ops, proc],
    suppliers: [supplier],
    stock_items: [stockItem],
    reorder_alerts: [reorderAlert],
    audit_logs: []
  };
}

function buildApp(store) {
  const app = express();
  app.use(express.json());
  app.use("/api", persistenceMiddleware(store));
  app.use("/api", router);
  app.use((error, _req, res, _next) => {
    res.status(error.statusCode || error.status || 500).json({
      success: false, message: error.message, code: error.code
    });
  });
  return app;
}

async function seedDatabase(pool, initialDb) {
  const client = await pool.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS store (id TEXT PRIMARY KEY, data JSONB NOT NULL);`);
    await client.query(
      `INSERT INTO store (id, data) VALUES ('main', $1) ON CONFLICT (id) DO UPDATE SET data = $1;`,
      [initialDb]
    );
  } finally {
    client.release();
  }
}

const req = async (baseUrl, subPath, { method = "GET", body, token } = {}) => {
  const res = await fetch(baseUrl + subPath, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const text = await res.text();
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
  return { status: res.status, body: parsed };
};

test("PROC-01: real PostgreSQL request-scoped req.db populates procurement stock reads; writes remain refused", { skip: skipSuite }, async (t) => {
  let pgServer, pool, server, baseUrl;

  t.before(async () => {
    pgServer = await startEphemeralPostgres();
    pool = new pg.Pool({ connectionString: pgServer.connectionString, max: 5 });
    await seedDatabase(pool, makeInitialDb());

    const store = createPostgresStore(":memory:", pool);
    server = await new Promise((resolve) => {
      const s = buildApp(store).listen(0, "127.0.0.1", () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${server.address().port}/api`;
  });

  t.after(async () => {
    try { if (server) await new Promise((r) => server.close(r)); } catch {}
    try { if (pool) await pool.end(); } catch {}
    try { if (pgServer) await pgServer.stop(); } catch {}
  });

  await t.test("Procurement & Stores reads stock items, suppliers, low-stock report, reorder alerts and their summary through the real app/middleware/router", async () => {
    const tokenProc = generateToken({ id: "u-proc", role: "Procurement & Stores", name: "Procurement ORAC" });

    const stockItems = await req(baseUrl, "/inventory/stock_items", { token: tokenProc });
    assert.equal(stockItems.status, 200);
    assert.equal(stockItems.body.success, true);
    assert.equal(stockItems.body.data.length, 1);
    assert.equal(stockItems.body.data[0].item_code, "ITEM-01");

    const suppliers = await req(baseUrl, "/inventory/suppliers", { token: tokenProc });
    assert.equal(suppliers.status, 200);
    assert.equal(suppliers.body.data.length, 1);

    const lowStock = await req(baseUrl, "/inventory/reports/low-stock", { token: tokenProc });
    assert.equal(lowStock.status, 200);
    assert.equal(lowStock.body.data.length, 1);

    // These two are the exact routes originally reported broken on staging
    // (403 / 500) because the handler read req.app.locals.store?.db instead
    // of the real request-scoped req.db this harness actually populates.
    const alerts = await req(baseUrl, "/inventory/reorder-alerts", { token: tokenProc });
    assert.equal(alerts.status, 200, "reorder-alerts must not 403/500 under real request-scoped PostgreSQL");
    assert.equal(alerts.body.ok, true);
    assert.equal(alerts.body.alerts.length, 1);

    const summary = await req(baseUrl, "/inventory/reorder-alerts/summary", { token: tokenProc });
    assert.equal(summary.status, 200, "reorder-alerts/summary must not 403/500 under real request-scoped PostgreSQL");
    assert.equal(summary.body.ok, true);
    assert.equal(summary.body.summary.total, 1);
    assert.equal(summary.body.summary.critical, 1);
  });

  await t.test("Procurement & Stores write to stock items remains refused", async () => {
    const tokenProc = generateToken({ id: "u-proc", role: "Procurement & Stores", name: "Procurement ORAC" });
    const res = await req(baseUrl, "/inventory/stock_items", {
      method: "POST",
      token: tokenProc,
      body: { item_code: "NEW-ITEM", item_name: "Should be refused", unit_of_measure: "ea" }
    });
    assert.equal(res.status, 403);
    assert.equal(res.body.success, false);
  });

  await t.test("Operations retains full read access unaffected by this change", async () => {
    const tokenOps = generateToken({ id: "u-ops", role: "Operations", name: "Operations ORAC" });
    const stockItems = await req(baseUrl, "/inventory/stock_items", { token: tokenOps });
    assert.equal(stockItems.status, 200);
    assert.equal(stockItems.body.data.length, 1);
  });
});
