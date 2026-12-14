import { test } from "node:test";
import assert from "node:assert/strict";
import { createStore, WRITE_LOCK_WAIT_MS } from "../src/postgresStore.js";
import { MAIN_QUERY_TIMEOUT_MS } from "../src/pool.js";

// A pool that never touches a network: every locked read gets the same tiny store row.
function fakePool() {
  return {
    async connect() {
      return {
        async query(sql) {
          if (/^SELECT data FROM store/.test(sql)) return { rowCount: 1, rows: [{ data: {} }] };
          return { rowCount: 1, rows: [] };
        },
        release() {}
      };
    }
  };
}

test("a save waiting behind a stuck save is refused with a retryable 503 instead of hanging", async () => {
  const store = createStore(":memory:", fakePool(), { lockWaitMs: 40 });
  const first = await store.read({ lock: true }); // holds the write lock and never finishes

  const started = Date.now();
  await assert.rejects(store.read({ lock: true }), (error) => {
    assert.equal(error.statusCode, 503);
    assert.equal(error.code, "STORE_BUSY");
    assert.match(error.message, /Nothing was changed/);
    return true;
  });
  assert.ok(Date.now() - started < 1000, "the refusal arrives promptly");

  // Once the stuck save ends, the queue keeps working: the refused slot does not block it.
  await store.release(first.release);
  const next = await store.read({ lock: true });
  assert.ok(next.release, "a later save acquires the lock normally");
  await store.release(next.release);
});

test("saves still run one at a time when nothing is stuck", async () => {
  const store = createStore(":memory:", fakePool(), { lockWaitMs: 1000 });
  const order = [];
  const a = await store.read({ lock: true });
  const waiting = store.read({ lock: true }).then((b) => { order.push("b"); return b; });
  order.push("a");
  await store.write({}, a.release);
  const b = await waiting;
  assert.deepEqual(order, ["a", "b"]);
  await store.release(b.release);
});

test("the main database pool has a client-side query ceiling above the server statement limit", () => {
  assert.ok(MAIN_QUERY_TIMEOUT_MS > 10_000, "above the 10 s server-side statement_timeout");
  assert.ok(MAIN_QUERY_TIMEOUT_MS <= 60_000);
  assert.ok(WRITE_LOCK_WAIT_MS > 0 && WRITE_LOCK_WAIT_MS <= 60_000);
});
