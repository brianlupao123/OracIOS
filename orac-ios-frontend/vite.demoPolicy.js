// Build configuration only. Keep the staging address out of production bundles.
export function isStagingApiBase(api) {
  return typeof api === "string" &&
    api.replace(/\/$/, "") === "https://orac-operations-api-staging.fly.dev/api";
}
