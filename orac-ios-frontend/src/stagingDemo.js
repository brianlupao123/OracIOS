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

export function practiceChoice(address, currentEmail, password) {
  const account = demoRoles.find(item => item.email === address);
  if (!account) return null;
  // A saved password belonging to another account must never be submitted.
  return { email: account.email, password: !currentEmail || currentEmail === address ? password : "" };
}

// A presenter explicitly opens the private file on this device. No browser
// storage, network lookup or bundled credentials. Only the selected account
// is submitted through the ordinary login flow.
export function createDemoSession(now = Date.now) {
  let credentials = new Map();
  let expiry = 0;
  let timer;
  function clear() {
    clearTimeout(timer);
    credentials.clear();
    expiry = 0;
  }
  function active() {
    if (now() >= expiry) clear();
    return credentials.size > 0;
  }
  function load(rows) {
    if (!Array.isArray(rows) || !rows.length || rows.length > demoRoles.length) throw new Error("Invalid demo file");
    const next = new Map();
    for (const row of rows) {
      if (!demoRoles.some(item => item.email === row?.email && item.role === row.role) ||
          row.status !== "Active Synthetic Fixture" || next.has(row.email) ||
          typeof row.password !== "string" || !row.password.trim()) throw new Error("Invalid demo account");
      next.set(row.email, row.password);
    }
    clear();
    credentials = next;
    expiry = now() + 15 * 60_000;
    timer = setTimeout(clear, 15 * 60_000);
  }
  return { clear, active, load, password: address => active() ? credentials.get(address) : undefined };
}

export const demoSession = createDemoSession();
