export function demoAvailable(origin, api) {
  return origin === "https://orac-portal-staging.onrender.com" &&
    (api || "").replace(/\/$/, "") === "https://orac-operations-api-staging.fly.dev/api";
}

export const demoRoles = [
  ["Sales", "sales"], ["Management", "management"],
  ["Operations", "ops"], ["Supervisor", "supervisor"],
  ["Technician", "tech"], ["Client Viewer", "client"],
  ["Finance", "finance"], ["Procurement & Stores", "procurement"],
  ["Fleet & Facilities", "fleet"], ["HSE & Quality", "hse"],
  ["Human Resources", "hr"], ["Admin", "admin"]
].map(([role, name]) => ({ role, email: name + "@orac.co.zw" }));

// Only successful demonstration sign-ins can start this fixed window.
// Switching never extends it. Nothing is written to browser storage.
export function createDemoWindow(now = Date.now) {
  let secret = "";
  let until = 0;
  function clear() { secret = ""; until = 0; }
  return {
    clear,
    start(value) {
      secret = value;
      until = now() + 10 * 60 * 1000;
      return until;
    },
    read() {
      if (now() >= until) clear();
      return secret;
    }
  };
}
