// Keep the existing behavior unless an environment explicitly opts out.
// This affects only the idle keep-alive ping. Rate-limit cleanup remains enabled.
export function shouldKeepDatabaseAlive(env = process.env) {
  return Boolean(env.DATABASE_URL) && env.DB_KEEP_ALIVE_ENABLED !== "false";
}
