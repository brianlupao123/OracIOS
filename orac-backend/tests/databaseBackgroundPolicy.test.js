import test from "node:test";
import assert from "node:assert/strict";
import { shouldKeepDatabaseAlive } from "../src/databaseBackgroundPolicy.js";

test("database keep-alive defaults to the existing behavior", () => {
  assert.equal(shouldKeepDatabaseAlive({ DATABASE_URL: "configured" }), true);
  assert.equal(shouldKeepDatabaseAlive({ DATABASE_URL: "configured", DB_KEEP_ALIVE_ENABLED: "true" }), true);
});
test("staging can opt out of keep-alive", () => {
  assert.equal(shouldKeepDatabaseAlive({ DATABASE_URL: "configured", DB_KEEP_ALIVE_ENABLED: "false" }), false);
});
test("no database means no keep-alive", () => {
  assert.equal(shouldKeepDatabaseAlive({}), false);
  assert.equal(shouldKeepDatabaseAlive({ DB_KEEP_ALIVE_ENABLED: "true" }), false);
});
