import jwt from "jsonwebtoken";
import { config } from "../config.js";
import { hitRateLimitCounter, RATE_LIMIT_QUERY_TIMEOUT_MS } from "../pool.js";
import { hashLimiterIp } from "../rateLimitSecret.js";

// In-memory, per-process rate limiting for the unauthenticated API surface.
//
// WHY THIS RUNS BEFORE persistenceMiddleware (see server.js): that middleware
// takes the store write lock (and, on PostgreSQL, opens a transaction with
// SELECT ... FOR UPDATE) for every non-GET request. A limiter placed inside the
// router would only run after the lock is held, so a flood would still queue
// on the lock. This limiter therefore answers 429 before any store access.
//
// LIMITS OF THIS DESIGN (owner decisions - see OWNER_DECISION_LOG in the packet):
//  * State is per process. With N running instances the effective limit is N x.
//    SEC-RL-01 (approved 2 December 2026): this limitation is now closed for the
//    PUBLIC_WRITE_ROUTES groups below via a PostgreSQL-backed shared counter
//    (see createPublicEndpointLimits's `pool` option) -- it still applies to the
//    login and protected-write counters further down, which remain in-memory
//    and out of scope for this change.
//  * req.ip is the proxy address unless TRUST_PROXY_HOPS is configured, in which
//    case the per-IP keys below degrade to one shared bucket. That is safe (it
//    only ever limits more) but coarse until the proxy topology is confirmed.
//  * The default numbers are PROVISIONAL and overridable by environment
//    variables. They are not an approved lockout policy.
//  * Login throttling counts FAILED attempts per email. An attacker can
//    therefore temporarily block a named user from signing in; that trade-off
//    needs an owner decision.

const MAX_KEYS = 10000;

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export function readLimitConfig(env = process.env) {
  return {
    disabled: env.RATE_LIMIT_DISABLED === "true",
    windowMs: positiveInt(env.RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000),
    apiWritesPerIp: positiveInt(env.RATE_LIMIT_API_WRITE_MAX, 300),
    loginFailuresPerEmail: positiveInt(env.RATE_LIMIT_LOGIN_FAILURES_MAX, 10),
    loginAttemptsPerIp: positiveInt(env.RATE_LIMIT_LOGIN_ATTEMPTS_MAX, 300),
    // Retained for backward compatibility; no longer consulted by the
    // PUBLIC_WRITE_ROUTES per-group check, which uses RATE_LIMIT_GROUP_DEFAULTS
    // instead (SEC-RL-01, approved 2 December 2026 -- "no combined public-write
    // budget" and "centralised as clearly named configuration constants").
    publicWritesPerIp: positiveInt(env.RATE_LIMIT_PUBLIC_WRITE_MAX, 30),
    publicWritesPerEmail: positiveInt(env.RATE_LIMIT_PUBLIC_EMAIL_MAX, 5)
  };
}

// Fixed-window counter with bounded memory.
export class WindowCounter {
  constructor({ windowMs, now = Date.now }) {
    this.windowMs = windowMs;
    this.now = now;
    this.entries = new Map();
  }

  prune() {
    const t = this.now();
    for (const [key, entry] of this.entries) {
      if (entry.resetAt <= t) this.entries.delete(key);
    }
  }

  slot(key) {
    const t = this.now();
    let entry = this.entries.get(key);
    if (entry && entry.resetAt <= t) {
      this.entries.delete(key);
      entry = undefined;
    }
    if (!entry) {
      if (this.entries.size >= MAX_KEYS) {
        this.prune();
        // Still full: share one overflow bucket so memory stays bounded and
        // the limiter fails closed (more limiting), never open.
        if (this.entries.size >= MAX_KEYS) key = "__overflow__";
        entry = this.entries.get(key);
      }
      if (!entry) {
        entry = { count: 0, resetAt: t + this.windowMs };
        this.entries.set(key, entry);
      }
    }
    return entry;
  }

  hit(key) {
    const entry = this.slot(key);
    entry.count += 1;
    return entry;
  }

  peek(key) {
    // Once saturated, unseen keys are charged to the shared overflow bucket.
    // Looking up only their original key would make per-email limits fail open.
    const entry = this.entries.get(key) || (this.entries.size >= MAX_KEYS ? this.entries.get("__overflow__") : undefined);
    if (!entry || entry.resetAt <= this.now()) return { count: 0, resetAt: 0 };
    return entry;
  }

  clear(key) {
    this.entries.delete(key);
  }
}

function tooMany(res, resetAt, now) {
  const seconds = Math.max(1, Math.ceil((resetAt - now()) / 1000));
  res.setHeader("Retry-After", String(seconds));
  return res.status(429).json({ success: false, message: "Too many requests. Please try again later." });
}

// SEC-RL-01: the limiter's own failure (a shared-store timeout/error), not a caller exceeding a threshold.
// Fails closed for every group (approved 2 December 2026): one generic, identical body regardless of which
// route/group/account/badge/challenge was involved, never disclosing route state, limiter state, account
// existence, badge/challenge existence, or any secret.
function tempUnavailable(res) {
  return res.status(503).json({ success: false, message: "Service temporarily unavailable. Please try again shortly." });
}

export function normalizedEmail(req) {
  const raw = req.body && typeof req.body === "object" ? req.body.email : "";
  return typeof raw === "string" ? raw.trim().toLowerCase().slice(0, 254) : "";
}

// Routes on the unauthenticated surface that WRITE (they take the store lock).
// A regression test compares this table with the public section of router.js.
export const PUBLIC_WRITE_ROUTES = [
  "POST /leads",
  "POST /public/enquiries",
  "POST /public/google-profile",
  "POST /public/feedback",
  "POST /auth/request-password-reset",
  "POST /auth/reset-password",
  "POST /auth/totp/verify",
  "POST /auth/totp/enrollment/start",
  "POST /auth/totp/enrollment/confirm",
  "POST /access-requests",
  "POST /auth/google",
  // U1, 1 December 2026: accountless-worker PIN-enrolment redemption. Public by design (see router.js);
  // rate-limited here like every other unauthenticated write, which also protects the enrolment code
  // against brute-force guessing on top of its own 256-bit entropy.
  "POST /attendance/pin-enrolment/redeem"
];
const PER_EMAIL_ROUTES = new Set([
  "POST /auth/request-password-reset",
  "POST /auth/reset-password",
  "POST /auth/totp/enrollment/start",
  "POST /auth/totp/enrollment/confirm",
  "POST /access-requests"
]);

// SEC-RL-01 (approved 2 December 2026): every PUBLIC_WRITE_ROUTES entry assigned to exactly one budget
// group -- no combined public-write budget. A regression test asserts this mapping's keys equal
// PUBLIC_WRITE_ROUTES exactly, so a future new public route cannot silently go unassigned.
export const RATE_LIMIT_BUDGET_GROUPS = Object.freeze({
  "POST /attendance/pin-enrolment/redeem": "pin-enrolment-redeem",
  "POST /auth/request-password-reset": "password-reset",
  "POST /auth/reset-password": "password-reset",
  "POST /auth/totp/verify": "totp",
  "POST /auth/totp/enrollment/start": "totp",
  "POST /auth/totp/enrollment/confirm": "totp",
  "POST /access-requests": "access-requests",
  "POST /auth/google": "identity-sso",
  "POST /public/google-profile": "identity-sso",
  "POST /public/feedback": "public-feedback",
  "POST /public/enquiries": "public-feedback",
  "POST /leads": "leads"
});

// Approved initial per-group budgets (SEC-RL-01, 2 December 2026) -- internal safety defaults only, never
// exposed in a public response, reviewed after staging load evidence. Deliberately NOT per-technician (the
// per-technician dimension originally proposed was explicitly rejected: it creates an avoidable, targeted
// denial-of-service path for a worker whose technician id is known). PIN redemption's actual security rests
// on its 256-bit one-time code and HMAC-signed badge, not on this limiter -- this is defense-in-depth.
export const RATE_LIMIT_GROUP_DEFAULTS = Object.freeze({
  "pin-enrolment-redeem": 30,
  "password-reset": 10,
  "totp": 10,
  "access-requests": 30,
  "identity-sso": 30,
  "public-feedback": 60,
  "leads": 60
});

// RATE_LIMIT_QUERY_TIMEOUT_MS is imported from pool.js, which now also enforces it server-side (statement_timeout
// and lock_timeout on the dedicated rateLimitPool) -- this file's own use of it below (the Promise.race in
// hitRateLimitCounter) is a second, independent backstop, not the sole mechanism. See pool.js and
// ORAC_SEC_RL01_CONCURRENCY_DECISION_RECORD_20261202.md.

// Never store a raw IP. HMAC-SHA256 under a secret dedicated to this purpose -- never JWT_SECRET, the
// attendance secret, or the badge secret (key separation). See rateLimitSecret.js for the fallback/fail-
// closed policy: a fixed local value in development/test, a hard failure (both here and, earlier, at
// server start-up via validateRateLimitSecretRuntime()) if RATE_LIMIT_HASH_SECRET is unset in production.

// Mount with app.use("/api", ...) AFTER express.json() and BEFORE persistenceMiddleware.
//
// `pool` (optional): a pg-Pool-shaped object (anything with an async `.query(sql, params)`), used to make
// the PUBLIC_WRITE_ROUTES per-group counters genuinely shared across every machine querying the same
// database -- the fix SEC-RL-01 is about. When omitted (every existing caller that does not pass it, and
// every environment without a real PostgreSQL connection), the group counters fall back to a correct,
// single-process WindowCounter per group -- exactly as correct as the counter this replaces for a single
// process, just not distributed. Production (server.js) passes the real pool only when STORE_DRIVER is
// postgres. `groupLimits` (optional): overrides RATE_LIMIT_GROUP_DEFAULTS for a specific call -- test-only
// dependency injection, never an environment variable, so the approved numbers stay the single source of
// truth in production.
export function createPublicEndpointLimits({ env = process.env, now = Date.now, pool, groupLimits } = {}) {
  const cfg = readLimitConfig(env);
  const emailWrites = new WindowCounter({ windowMs: cfg.windowMs, now });
  const loginAttemptsByIp = new WindowCounter({ windowMs: cfg.windowMs, now });
  const loginFailuresByEmail = new WindowCounter({ windowMs: cfg.windowMs, now });
  const apiWritesByIp = new WindowCounter({ windowMs: cfg.windowMs, now });
  const limits = { ...RATE_LIMIT_GROUP_DEFAULTS, ...(groupLimits || {}) };

  // In-memory fallback counters, one per budget group, used only when no `pool` is supplied.
  const fallbackCountersByGroup = Object.create(null);
  for (const group of new Set(Object.values(RATE_LIMIT_BUDGET_GROUPS))) {
    fallbackCountersByGroup[group] = new WindowCounter({ windowMs: cfg.windowMs, now });
  }

  // Returns true if the request may proceed; otherwise it has already sent a response (429 or 503).
  async function checkGroupBudget(req, res, route) {
    const group = RATE_LIMIT_BUDGET_GROUPS[route];
    if (!group) return true; // not a grouped route; should not happen while the regression test holds
    const ip = req.ip || "unknown-ip";
    const limiterKey = hashLimiterIp(ip, env);
    const limit = limits[group];
    const windowStart = Math.floor(now() / cfg.windowMs) * cfg.windowMs;

    if (pool) {
      const checkStartedAt = now();
      const timing = {};
      try {
        const count = await hitRateLimitCounter({
          pool, budgetGroup: group, limiterKey, windowStart, timeoutMs: RATE_LIMIT_QUERY_TIMEOUT_MS, timing
        });
        if (count > limit) { tooMany(res, windowStart + cfg.windowMs, now); return false; }
        return true;
      } catch (err) {
        // SEC-RL-01 (3 December 2026): classify the failure so it can be told apart after the fact --
        // never the connection string, query text, or any request/account data, only a SQLSTATE/driver
        // error code (if any), the error's own name, whether it was this file's own client-side race
        // timer (see hitRateLimitCounter in pool.js) rather than a thrown driver error, and elapsed time.
        console.error("Rate limit check failed", {
          group,
          elapsedMs: now() - checkStartedAt,
          checkoutMs: timing.checkoutMs ?? null,
          phase: timing.phase ?? null,
          phaseElapsedMs: timing.phaseElapsedMs ?? null,
          setupMs: timing.setupMs ?? null,
          statementMs: timing.statementMs ?? null,
          errorCode: err && err.code ? err.code : null,
          errorName: err && err.name ? err.name : null,
          isClientSideTimeout: Boolean(err && err.message === "RATE_LIMIT_QUERY_TIMEOUT")
        });
        // SEC-RL-01: fail closed for every group -- the shared limiter being unreachable is not a
        // green light. Generic response, identical regardless of group; see tempUnavailable().
        tempUnavailable(res);
        return false;
      }
    }

    const entry = fallbackCountersByGroup[group].hit(limiterKey);
    if (entry.count > limit) { tooMany(res, entry.resetAt, now); return false; }
    return true;
  }

  const middleware = async (req, res, next) => {
    const route = `${req.method} ${req.path}`;
    const ip = req.ip || "unknown-ip";
    const isWrite = !["GET", "HEAD", "OPTIONS"].includes(req.method);
    const isPublicWrite = route === "POST /auth/login" || PUBLIC_WRITE_ROUTES.includes(route);

    // Reject unknown/protected writes before persistenceMiddleware acquires the
    // global store lock. Verify the signature here; authMiddleware still checks
    // that the account is active and applies role and record-scope permissions.
    if (isWrite && !isPublicWrite) {
      if (!cfg.disabled) {
        const attempt = apiWritesByIp.hit(ip);
        if (attempt.count > cfg.apiWritesPerIp) return tooMany(res, attempt.resetAt, now);
      }
      const match = /^Bearer ([^\s]+)$/.exec(req.headers?.authorization || "");
      if (!match) return res.status(401).json({ success: false, message: "Unauthorized. Token missing or invalid." });
      try {
        jwt.verify(match[1], config.jwtSecret, { algorithms: ["HS256"] });
      } catch {
        return res.status(401).json({ success: false, message: "Unauthorized. Token missing or invalid." });
      }
      return next();
    }

    if (cfg.disabled) return next();

    if (route === "POST /auth/login") {
      const attempts = loginAttemptsByIp.hit(ip);
      if (attempts.count > cfg.loginAttemptsPerIp) return tooMany(res, attempts.resetAt, now);
      const email = normalizedEmail(req);
      if (email && loginFailuresByEmail.peek(email).count >= cfg.loginFailuresPerEmail) {
        return tooMany(res, loginFailuresByEmail.peek(email).resetAt, now);
      }
      // Observe the outcome: failed sign-ins count against the email, a
      // successful one clears it. Only 401 counts (not validation errors).
      const originalJson = res.json.bind(res);
      res.json = (...args) => {
        if (email) {
          if (res.statusCode === 401) loginFailuresByEmail.hit(email);
          else if (res.statusCode >= 200 && res.statusCode < 300) loginFailuresByEmail.clear(email);
        }
        return originalJson(...args);
      };
      return next();
    }

    if (PUBLIC_WRITE_ROUTES.includes(route)) {
      const ok = await checkGroupBudget(req, res, route);
      if (!ok) return; // response already sent (429 or 503)
      if (PER_EMAIL_ROUTES.has(route)) {
        const email = normalizedEmail(req);
        if (email) {
          const perEmail = emailWrites.hit(`${route}|${email}`);
          if (perEmail.count > cfg.publicWritesPerEmail) return tooMany(res, perEmail.resetAt, now);
        }
      }
    }
    return next();
  };
  middleware.config = cfg;
  return middleware;
}
