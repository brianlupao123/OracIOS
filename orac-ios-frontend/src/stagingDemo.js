export function demoAvailable(origin, stagingBuild = typeof __ORAC_STAGING_DEMO_BUILD__ !== "undefined" && __ORAC_STAGING_DEMO_BUILD__) {
  return stagingBuild === true && origin === "https://orac-portal-staging.onrender.com";
}

export const demoRoles = [
  ["Sales", "sales"], ["Management", "management"],
  ["Operations", "ops"], ["Supervisor", "supervisor"],
  ["Technician", "tech"], ["Client Viewer", "client"],
  ["Finance", "finance"], ["Procurement & Stores", "procurement"],
  ["Fleet & Facilities", "fleet"], ["HSE & Quality", "hse"],
  ["Human Resources", "hr"], ["Admin", "admin"]
].map(([role, name]) => ({ role, email: name + "@orac.co.zw" }));

export function practiceChoice(address, currentEmail, password) {
  const account = demoRoles.find(item => item.email === address);
  if (!account) return null;
  // A saved password belonging to another account must never be submitted.
  return { email: account.email, password: !currentEmail || currentEmail === address ? password : "" };
}

// The shared code is held in memory for the current demonstration.
let accessCode = "";
let expires = 0;
export const demoSession = {
  load(code) { accessCode = code.trim(); expires = Date.now() + 15 * 60_000; },
  clear() { accessCode = ""; expires = 0; },
  active() { if (Date.now() >= expires) this.clear(); return Boolean(accessCode); },
  matches(email, password) {
    return this.active() && password === accessCode && demoRoles.some(role => role.email === email);
  },
  password() { return this.active() ? accessCode : ""; }
};
