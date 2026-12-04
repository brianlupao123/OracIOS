import assert from "node:assert/strict";
import test from "node:test";
import { connectWithRetry } from "../src/pool.js";
import { createStore } from "../src/postgresStore.js";

function fakeConnectingPool(errors) {
  const queue = [...errors];
  let calls = 0;
  const client = { query: async () => ({ rowCount: 0, rows: [] }), release() {} };
  return {
    calls: () => calls,
    pool: {
      async connect() {
        calls += 1;
        const next = queue.shift();
        if (next) throw next;
        return client;
      }
    }
  };
}

test("connectWithRetry returns the client on the first try when connect() succeeds", async () => {
  const fake = fakeConnectingPool([]);
  const client = await connectWithRetry(fake.pool);
  assert.ok(client);
  assert.equal(fake.calls(), 1);
});

test("connectWithRetry retries once and succeeds after a transient 'Connection terminated' error", async () => {
  const fake = fakeConnectingPool([new Error("Connection terminated unexpectedly")]);
  const client = await connectWithRetry(fake.pool, { delayMs: 1 });
  assert.ok(client);
  assert.equal(fake.calls(), 2, "connect() should have been attempted twice");
});

test("connectWithRetry does not retry a non-transient error (fails fast)", async () => {
  const fake = fakeConnectingPool([new Error("password authentication failed for user \"orac\"")]);
  await assert.rejects(
    () => connectWithRetry(fake.pool, { delayMs: 1 }),
    /password authentication failed/
  );
  assert.equal(fake.calls(), 1, "a non-transient error must not be retried");
});

test("connectWithRetry surfaces the error once retries are exhausted", async () => {
  const fake = fakeConnectingPool([
    new Error("Connection terminated due to connection timeout"),
    new Error("Connection terminated due to connection timeout")
  ]);
  await assert.rejects(
    () => connectWithRetry(fake.pool, { attempts: 2, delayMs: 1 }),
    /Connection terminated/
  );
  assert.equal(fake.calls(), 2, "must not retry beyond the configured attempt count");
});

// Integration-level: the exact call sites in postgresStore.js that staging logs showed failing
// (postgresStore.js's two databasePool.connect() calls) now survive one transient drop.
function fakeStorePool(connectErrors, data = { users: [], audit_logs: [] }) {
  const queue = [...connectErrors];
  const client = {
    async query(sql) {
      if (sql.startsWith("SELECT data")) return { rowCount: 1, rows: [{ data }] };
      if (sql === "BEGIN" || sql.startsWith("SET LOCAL") || sql === "COMMIT" || sql === "ROLLBACK") {
        return { rowCount: 0, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    },
    release() {}
  };
  return {
    async connect() {
      const next = queue.shift();
      if (next) throw next;
      return client;
    }
  };
}

test("read({ lock: false }) survives one transient connection drop (the failing staging call site)", async () => {
  const pool = fakeStorePool([new Error("Connection terminated unexpectedly")]);
  const store = createStore(":memory:", pool);
  const { db, release } = await store.read({ lock: false });
  assert.deepEqual(db.users, []);
  assert.equal(release, null);
});

test("the default locked read survives one transient connection drop", async () => {
  const pool = fakeStorePool([new Error("Connection terminated due to connection timeout")]);
  const store = createStore(":memory:", pool);
  const { db, release } = await store.read();
  assert.deepEqual(db.users, []);
  assert.ok(release);
});
