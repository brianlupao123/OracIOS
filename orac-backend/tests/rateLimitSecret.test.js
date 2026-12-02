import test from "node:test";
import assert from "node:assert/strict";
import { rateLimitHashSecret, hashLimiterIp, validateRateLimitSecretRuntime } from "../src/rateLimitSecret.js";

// SEC-RL-01 corrective revision (2 December 2026): RATE_LIMIT_HASH_SECRET must fail closed in production
// (staging included -- it runs with the same NODE_ENV=production per fly.toml), and must stay a
// deterministic, isolated, obviously-local fallback everywhere else. Mirrors attendanceFoundations.test.js's
// coverage of validateAttendanceRuntime().

test("production without RATE_LIMIT_HASH_SECRET refuses start-up, and lazily refuses at first use too", () => {
  assert.throws(() => validateRateLimitSecretRuntime({ NODE_ENV: "production" }), /RATE_LIMIT_HASH_SECRET/);
  assert.throws(() => validateRateLimitSecretRuntime({ NODE_ENV: "production", RATE_LIMIT_HASH_SECRET: "" }), /RATE_LIMIT_HASH_SECRET/);
  assert.throws(() => validateRateLimitSecretRuntime({ NODE_ENV: "production", RATE_LIMIT_HASH_SECRET: "   " }), /RATE_LIMIT_HASH_SECRET/);
  assert.throws(() => rateLimitHashSecret({ NODE_ENV: "production" }), /RATE_LIMIT_HASH_SECRET/);
  assert.throws(() => hashLimiterIp("203.0.113.42", { NODE_ENV: "production" }), /RATE_LIMIT_HASH_SECRET/);
});

test("production (staging included) rejects a weak or reused secret", () => {
  assert.throws(
    () => validateRateLimitSecretRuntime({ NODE_ENV: "production", RATE_LIMIT_HASH_SECRET: "short" }),
    /at least 32/
  );
  // the obviously-local fallback value itself, pasted into production by mistake, must still fail
  assert.throws(
    () => validateRateLimitSecretRuntime({
      NODE_ENV: "production",
      RATE_LIMIT_HASH_SECRET: "orac-local-development-rate-limit-secret-not-for-production"
    }),
    /at least 32/
  );
  assert.throws(
    () => validateRateLimitSecretRuntime({
      NODE_ENV: "production",
      RATE_LIMIT_HASH_SECRET: "x".repeat(40),
      JWT_SECRET: "x".repeat(40)
    }),
    /must not reuse JWT_SECRET/
  );
  assert.throws(
    () => validateRateLimitSecretRuntime({
      NODE_ENV: "production",
      RATE_LIMIT_HASH_SECRET: "y".repeat(40),
      ORAC_ATTENDANCE_SECRET: "y".repeat(40)
    }),
    /must not reuse ORAC_ATTENDANCE_SECRET/
  );
  // a staging deployment is NODE_ENV=production with its own DATABASE_URL (see fly.toml) -- same checks apply
  assert.throws(
    () => validateRateLimitSecretRuntime({ NODE_ENV: "production" }),
    /RATE_LIMIT_HASH_SECRET/,
    "staging shares production's NODE_ENV and must be refused identically"
  );
});

test("production with a strong, unique secret passes start-up and is actually used", () => {
  const env = { NODE_ENV: "production", RATE_LIMIT_HASH_SECRET: "z".repeat(40), JWT_SECRET: "a".repeat(40) };
  validateRateLimitSecretRuntime(env); // must not throw
  assert.equal(rateLimitHashSecret(env), "z".repeat(40));
});

test("development/test mode never blocks start-up, even with no secret set at all", () => {
  validateRateLimitSecretRuntime({ NODE_ENV: "development" });
  validateRateLimitSecretRuntime({ NODE_ENV: "test" });
  validateRateLimitSecretRuntime({});
});

test("development/test fallback is deterministic and isolated: identical across independent calls, and unaffected by production's rules", () => {
  const envA = { NODE_ENV: "test" };
  const envB = { NODE_ENV: "test" }; // a separate object, standing in for a second app instance
  const secretA = rateLimitHashSecret(envA);
  const secretB = rateLimitHashSecret(envB);
  assert.equal(secretA, secretB, "two independent test-mode instances must derive the identical fallback secret");
  assert.ok(secretA.length >= 32, "the fallback itself is long enough to produce a well-formed HMAC");

  const digestA = hashLimiterIp("198.51.100.7", envA);
  const digestB = hashLimiterIp("198.51.100.7", envB);
  assert.equal(digestA, digestB, "the same IP under the same (fallback) secret must hash identically across instances");
  assert.match(digestA, /^[0-9a-f]{64}$/);
  assert.notEqual(secretA, "x".repeat(32), "the test-mode fallback must not coincide with an arbitrary production-looking value");
});

test("the fallback never satisfies production's strength/uniqueness rule if copied there verbatim", () => {
  const fallback = rateLimitHashSecret({ NODE_ENV: "test" });
  assert.throws(
    () => validateRateLimitSecretRuntime({ NODE_ENV: "production", RATE_LIMIT_HASH_SECRET: fallback }),
    /at least 32/,
    "the development/test fallback must be rejected if it ever reaches a production environment"
  );
});
