import { createHmac } from "node:crypto";

// One server secret, RATE_LIMIT_HASH_SECRET, used only to derive the HMAC digest the distributed rate
// limiter stores in place of a raw client IP. Kept independent of JWT_SECRET, ORAC_ATTENDANCE_SECRET and
// the badge-signing key -- compromising one secret must not let an attacker reconstruct another. The value
// is never logged, stored, or returned.
//
// Development and test fall back to a fixed, obviously-local value (same convention as DEV_JWT_SECRET in
// config.js and DEV_ATTENDANCE_SECRET in attendance/secret.js). In production the secret is mandatory, must
// be strong, and must not collide with another secret already in use; validateRateLimitSecretRuntime() is
// called from validateRuntimeConfig() so a mis-configured deployment fails at start-up, not at first request.
//
// This module has no dependency on config.js (unlike attendance/secret.js, which is also import-free of it)
// so that config.js can import validateRateLimitSecretRuntime() here without a circular import -- rateLimit.js
// itself already imports config.js for the unrelated JWT check on protected writes.
const DEV_RATE_LIMIT_HASH_SECRET = "orac-local-development-rate-limit-secret-not-for-production";
export const MIN_PRODUCTION_RATE_LIMIT_SECRET_LENGTH = 32;

const isProduction = (env) => (env.NODE_ENV || "development") === "production";

export function rateLimitHashSecret(env = process.env) {
  const value = env.RATE_LIMIT_HASH_SECRET;
  if (value && value.trim().length > 0) return value;
  if (isProduction(env)) {
    throw new Error("RATE_LIMIT_HASH_SECRET must be set before the distributed rate limiter can run in production.");
  }
  return DEV_RATE_LIMIT_HASH_SECRET;
}

export function hashLimiterIp(ip, env = process.env) {
  return createHmac("sha256", rateLimitHashSecret(env)).update(String(ip)).digest("hex");
}

// Start-up check, mirroring validateAttendanceRuntime(): fails closed before the server ever accepts a
// request, rather than lazily on the first call to rateLimitHashSecret(). Staging runs with the same
// NODE_ENV=production as production (see fly.toml) and is covered by this same check, by design.
export function validateRateLimitSecretRuntime(env = process.env) {
  if (!isProduction(env)) return;
  const value = env.RATE_LIMIT_HASH_SECRET;
  if (!value || value.trim().length === 0) {
    throw new Error("Production RATE_LIMIT_HASH_SECRET must be set before the distributed rate limiter can run.");
  }
  if (value === DEV_RATE_LIMIT_HASH_SECRET || value.length < MIN_PRODUCTION_RATE_LIMIT_SECRET_LENGTH) {
    throw new Error(
      `Production RATE_LIMIT_HASH_SECRET must be set to a strong value of at least ${MIN_PRODUCTION_RATE_LIMIT_SECRET_LENGTH} characters.`
    );
  }
  if (env.JWT_SECRET && value === env.JWT_SECRET) {
    throw new Error("RATE_LIMIT_HASH_SECRET must not reuse JWT_SECRET.");
  }
  if (env.ORAC_ATTENDANCE_SECRET && value === env.ORAC_ATTENDANCE_SECRET) {
    throw new Error("RATE_LIMIT_HASH_SECRET must not reuse ORAC_ATTENDANCE_SECRET.");
  }
}
