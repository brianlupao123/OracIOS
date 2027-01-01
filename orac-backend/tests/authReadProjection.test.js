import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/postgresStore.js";

function fakePool() {
  const queries = [];
  let releases = 0;
  const client = {
    async query(sql) {
      queries.push(sql);
      return { rowCount: 1, rows: [{ data: { users: [{ id: "u1", is_active: true }] } }] };
    },
    release() { releases++; }
  };
  return { queries, get releases() { return releases; }, async connect() { return client; } };
}

test("auth read selects users only and releases the connection", async () => {
  const pool = fakePool();
  const result = await createStore(null, pool).read({ lock: false, projection: "auth" });
  assert.match(pool.queries[0], /jsonb_build_object\('users'/);
  assert.equal(result.db.users[0].id, "u1");
  assert.equal(result.release, null);
  assert.equal(pool.releases, 1);
});

test("ordinary reads and locked writes cannot use the auth projection", async () => {
  const pool = fakePool();
  const store = createStore(null, pool);
  await store.read({ lock: false });
  const result = await store.read({ lock: true, projection: "auth" });
  assert.equal(pool.queries[0], "SELECT data FROM store WHERE id = 'main'");
  assert.ok(pool.queries.some(sql => sql === "SELECT data FROM store WHERE id = 'main' FOR UPDATE"));
  await store.release(result.release);
});

import { EventEmitter } from "node:events";
import { persistenceMiddleware } from "../src/persistenceMiddleware.js";

test("projection is opt-in and limited to the two account reads", async () => {
  const previous = process.env.ORAC_AUTH_READ_PROJECTION;
  const totp = process.env.ORAC_TOTP_PROTECTED_ROLES;
  try {
    delete process.env.ORAC_TOTP_PROTECTED_ROLES;
    process.env.ORAC_AUTH_READ_PROJECTION = "true";
    async function options(method, path) {
      let captured;
      const store = { async read(o) { captured = o; return { db: {}, release: null }; }, async release() {} };
      const res = new EventEmitter();
      res.json = res.send = res.end = () => res;
      await persistenceMiddleware(store)({ method, path }, res, () => {});
      return captured;
    }
    assert.equal((await options("POST", "/auth/login")).projection, "auth");
    assert.equal((await options("GET", "/auth/me")).projection, "auth");
    assert.equal((await options("GET", "/quotations")).projection, undefined);
    assert.deepEqual(await options("POST", "/quotations"), { lock: true });
    process.env.ORAC_TOTP_PROTECTED_ROLES = "Admin";
    assert.deepEqual(await options("POST", "/auth/login"), { lock: true });
    delete process.env.ORAC_AUTH_READ_PROJECTION;
    assert.deepEqual(await options("GET", "/auth/me"), { lock: false });
  } finally {
    if (previous === undefined) delete process.env.ORAC_AUTH_READ_PROJECTION;
    else process.env.ORAC_AUTH_READ_PROJECTION = previous;
    if (totp === undefined) delete process.env.ORAC_TOTP_PROTECTED_ROLES;
    else process.env.ORAC_TOTP_PROTECTED_ROLES = totp;
  }
});
