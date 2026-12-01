import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { routerSource, routerOnlySource, authAt } from "./helpers/routerSourceHelper.js";

const src = routerOnlySource;
const lines = src.split("\n");
const authLine = lines.findIndex((l) => /^router\.use\(authMiddleware\);/.test(l));

test("router.use(authMiddleware) exists and all module router.use() calls come after it", () => {
  const uses = lines.map((l, i) => ({ l, i })).filter(({ l }) => /^router\.use\(/.test(l));
  assert.ok(uses.length >= 2, "at least publicRoutes and authMiddleware must be router.use()");
  const preAuth = uses.filter(({ i }) => i < authLine);
  const postAuth = uses.filter(({ i }) => i > authLine);
  assert.equal(preAuth.length, 1, "only publicRoutes may be router.use() before authMiddleware");
  assert.ok(preAuth[0].l.includes("publicRoutes"), "pre-auth router.use must be publicRoutes");
  for (const { l } of postAuth) {
    assert.ok(/^router\.use\(\w+Routes\);/.test(l), `post-auth router.use must be a module route: ${l}`);
  }
});

test("the unauthenticated route allowlist includes only the reviewed routes and TOTP verification", () => {
  const before = lines.slice(0, authLine).join("\n");
  const found = [...before.matchAll(/^router\.(get|post|put|patch|delete)\(\s*"([^"]+)"/gm)].map((m) => `${m[1].toUpperCase()} ${m[2]}`).sort();
  assert.deepEqual(found, [
    "POST /access-requests", "POST /attendance/pin-enrolment/redeem", "POST /auth/google", "POST /auth/login", "POST /auth/request-password-reset", "POST /auth/reset-password",
    "POST /auth/totp/enrollment/start", "POST /auth/totp/enrollment/confirm", "POST /auth/totp/verify", "POST /leads"
  ].sort());
});

test("no route is registered with a template literal or variable path before the auth line", () => {
  const before = lines.slice(0, authLine).join("\n");
  assert.equal(/router\.(get|post|put|patch|delete)\(\s*[`a-zA-Z_]/.test(before), false);
});

test("no route file other than router.js mounts handlers on the app", () => {
  const server = readFileSync(new URL("../server.js", import.meta.url), "utf8").replace(/\r/g, "");
  const mounts = [...server.matchAll(/^app\.(get|post|put|patch|delete)\(\s*"([^"]+)"/gm)].map((m) => `${m[1].toUpperCase()} ${m[2]}`);
  assert.deepEqual(mounts, ["GET /healthz"], "any new app-level route bypasses the auth line");
});

test("server.js never logs tokens, passwords or connection strings", () => {
  for (const f of ["../server.js", "../src/controllers/authController.js", "../src/controllers/totpController.js", "../src/controllers/accessRequestsController.js", "../src/accountTokens.js"]) {
    const s = readFileSync(new URL(f, import.meta.url), "utf8");
    for (const m of s.matchAll(/console\.(log|info|warn|error)\(([^;]*)\)/g)) {
      assert.equal(/token|password|DATABASE_URL|secret|link/i.test(m[2]), false, `${f}: ${m[0]}`);
    }
  }
});