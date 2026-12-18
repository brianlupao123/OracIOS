import crypto from "node:crypto";

// This list names the fictional staging accounts only.
const accounts = new Map([
  ["sales","Sales"], ["management","Management"], ["ops","Operations"],
  ["supervisor","Supervisor"], ["tech","Technician"], ["client","Client Viewer"],
  ["finance","Finance"], ["procurement","Procurement & Stores"],
  ["fleet","Fleet & Facilities"], ["hse","HSE & Quality"],
  ["hr","Human Resources"], ["admin","Admin"]
].map(([name, role]) => [name + "@orac.co.zw", role]));

export function matchesManagementDemo(user, code, env = process.env) {
  if (env.FLY_APP_NAME !== "orac-operations-api-staging" ||
      !/^[a-f0-9]{64}$/.test(env.ORAC_MANAGEMENT_DEMO_HASH || "") ||
      !user?.is_active || !accounts.has(String(user.email).toLowerCase()) || accounts.get(String(user.email).toLowerCase()) !== user.role ||
      typeof code !== "string" || code.length > 256) return false;
  const actual = crypto.createHash("sha256").update(code).digest();
  return crypto.timingSafeEqual(actual, Buffer.from(env.ORAC_MANAGEMENT_DEMO_HASH, "hex"));
}
