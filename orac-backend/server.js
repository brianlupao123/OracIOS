import express from "express";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import apiRouter from "./src/router.js";
import { config, validateRuntimeConfig } from "./src/config.js";

validateRuntimeConfig();

import { ensureTableExists, ensureRateLimitTableExists, pool, rateLimitPool, closeRateLimitPool } from "./src/pool.js";
import { store } from "./src/configuredStore.js";

import { persistenceMiddleware } from "./src/persistenceMiddleware.js";
import { selectScopedJsonParser, DEFAULT_JSON_BODY_LIMIT, POD_UPLOAD_JSON_BODY_LIMIT } from "./src/middleware/jsonBodyLimit.js";
import { securityHeaders } from "./src/middleware/securityHeaders.js";
import { createPublicEndpointLimits } from "./src/middleware/rateLimit.js";
import { createCors } from "./src/middleware/cors.js";
import { errorHandler } from "./src/middleware/errorHandler.js";
import { readOfficeDirectory } from "./src/modules/office-directory/directoryReader.js";
import { updateOfficeDueReminders } from "./src/services/officeDueReminders.js";
import { setGuideFeatureResolver } from "./src/services/guideDestinations.js";
const guideFlags = { procurement:"VITE_ORAC_PROCUREMENT_SUBSYSTEM", fleetHse:"VITE_ORAC_FLEET_HSE_SUBSYSTEM", artisanVault:"VITE_ORAC_ARTISAN_VAULT_SUBSYSTEM" };
setGuideFeatureResolver(feature => process.env[guideFlags[feature]] === "enabled");
import { updateFleetLicenceReminders } from "./src/services/fleetLicenceReminders.js";
import { scanAndGenerateAlerts } from "./src/services/reorderAlertService.js";
import { evaluateArtisanVault } from "./src/services/expiryWatcherService.js";

const __dirname = resolve(fileURLToPath(new URL(".", import.meta.url)));
const publicDir = join(__dirname, "public");

export { store };



if (config.storeDriver === "postgres") {
  await ensureTableExists();
  await ensureRateLimitTableExists();
}

const app = express();
app.disable("x-powered-by");

// Trust forwarded headers only when the operator states how many proxy hops sit
// in front of this service (Render / Fly are normally 1). Unset by default: a
// wrong value would let a client spoof req.ip, which the rate limiter keys on.
const trustProxyHops = Number(process.env.TRUST_PROXY_HOPS);
if (Number.isInteger(trustProxyHops) && trustProxyHops > 0) app.set("trust proxy", trustProxyHops);

app.use(securityHeaders({ isProduction: config.isProduction }));
app.use(selectScopedJsonParser({
  defaultParser: express.json({ limit: DEFAULT_JSON_BODY_LIMIT }),
  podParser: express.json({ limit: POD_UPLOAD_JSON_BODY_LIMIT })
}));

// Render probes this endpoint without an application session. Keeping it
// outside the API router means a healthy service is not marked unavailable
// merely because its protected routes require a bearer token.
app.get("/healthz", (req, res) => {
  res.status(200).json({ success: true, status: "ok", store_driver: config.storeDriver });
});

// CORS — allow the deployed frontend to call the API
const ALLOWED_ORIGINS = (process.env.CORS_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean);
app.use(createCors({ allowedOrigins: ALLOWED_ORIGINS, isProduction: config.isProduction }));

// Rate limits for the unauthenticated endpoints. This MUST stay ahead of
// persistenceMiddleware: that middleware takes the store lock for every write.
// SEC-RL-01 (approved 2 December 2026): pass the dedicated rateLimitPool only on PostgreSQL, so the
// public-write budget groups are genuinely shared across every Fly machine querying the same database. On
// the JSON driver (local dev, CI) no pool is passed and the limiter falls back to its in-memory,
// single-process counters -- correct for a single process, unchanged in practice from before this change.
// Corrective revision (2 December 2026): rateLimitPool is a SEPARATE, small pool, never the main `pool`
// used for the JSON-blob store -- see pool.js and ORAC_SEC_RL01_CONCURRENCY_DECISION_RECORD_20261202.md for
// why sharing one pool between the two let a rate-limit burst starve unrelated database access.
app.use("/api", createPublicEndpointLimits({ pool: config.storeDriver === "postgres" ? rateLimitPool : undefined }));

// Mutex lock middleware for API routes
app.use("/api", persistenceMiddleware(store));

// API Routes
app.use("/api", apiRouter);

app.use("/api", (req, res) => {
  res.status(404).json({ success: false, message: "API route not found." });
});

// Static files
app.use(express.static(publicDir));

// Fallback for browser routes
app.use((req, res) => {
  res.sendFile(join(publicDir, "index.html"));
});

// Global error handler (uses ORAC AppError hierarchy)
app.use(errorHandler);

export const server = app.listen(config.port, () => {
  console.log(`Orac-IOS running at http://localhost:${config.port}`);
});

// Background Worker: Daily statutory compliance & inventory reorder audit (GAP 9)
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

async function runDailySystemAudit() {
  if (process.env.NODE_ENV === "test") return;
  try {
    const { db, release } = await store.read({ lock: true });
    try {
      scanAndGenerateAlerts({ store, db });
      updateFleetLicenceReminders(db);
      updateOfficeDueReminders(db, new Date(), { readDirectory: readOfficeDirectory });
      evaluateArtisanVault(db.artisan_qualifications || [], db.mine_site_inductions || []);
      await store.write(db, release);
      console.log("[SYSTEM] Daily statutory compliance & inventory audit completed.");
    } catch (innerErr) {
      if (release) await store.release(release);
      throw innerErr;
    }
  } catch (err) {
    console.error("[SYSTEM ERROR] Automated audit failed:", err.message);
  }
}

if (process.env.NODE_ENV !== "test") {
  const auditTimer = setTimeout(runDailySystemAudit, 10000);
  const auditInterval = setInterval(runDailySystemAudit, TWENTY_FOUR_HOURS_MS);
  if (auditTimer.unref) auditTimer.unref();
  if (auditInterval.unref) auditInterval.unref();
}

// SEC-RL-01 corrective revision (2 December 2026): close both PostgreSQL pools cleanly on shutdown -- the
// main pool and the dedicated rate-limit pool -- so neither is left holding open connections against the
// database when the process exits. No shutdown handling existed for either pool before this change.
if (process.env.NODE_ENV !== "test") {
  const shutdown = async () => {
    try {
      await Promise.all([closeRateLimitPool(), pool.end()]);
    } catch (err) {
      console.error("Database pool shutdown failed:", err.message);
    } finally {
      process.exit(0);
    }
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}
