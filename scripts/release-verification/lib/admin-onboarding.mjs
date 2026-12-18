// Production Admin onboarding is done by an existing Admin through the normal ORAC account setup flow.
// This module only records and checks evidence. It never creates an account, issues a link or handles a password.
import { ROLE_NAMES } from "../../staging-acceptance/lib/roles.mjs";

const ISO = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) && !Number.isNaN(Date.parse(value));

export const TOP_LEVEL_ADMIN_ROLE = "Admin";

export function assessAdminOnboarding(section, { now }) {
  if (!section || typeof section !== "object") {
    return { status: "blocked", detail: "Not evidenced: no admin_onboarding section. The requested administrator has not been recorded as onboarded." };
  }
  const problems = [];
  const gaps = [];
  const role = section.requested_role;
  if (role !== TOP_LEVEL_ADMIN_ROLE) {
    const unknown = !ROLE_NAMES.includes(role);
    problems.push(unknown
      ? `Requested role "${role}" is not one of the 12 ORAC roles. The checked-in top-level role is "${TOP_LEVEL_ADMIN_ROLE}"; there is no Super Admin privilege.`
      : `Requested role is "${role}", not "${TOP_LEVEL_ADMIN_ROLE}".`);
  }
  const preflight = section.preflight;
  if (!preflight || !preflight.inspect_ref || !Number.isInteger(preflight.active_admin_count_before)) {
    gaps.push("read-only preflight (scripts/inspect-admin-access.js output) is not recorded with preflight.inspect_ref and active_admin_count_before");
  } else if (preflight.active_admin_count_before < 1) {
    problems.push("Preflight shows no active Admin, so nobody can use the normal setup flow. Stop and decide how to recover access.");
  }
  const flow = section.setup_flow || {};
  const state = flow.status;
  if (!["not_started", "link_issued", "completed"].includes(state)) {
    gaps.push("setup_flow.status must be not_started, link_issued or completed");
  } else if (state === "not_started") {
    gaps.push("the real account invitation has not been performed");
  } else if (state === "link_issued") {
    gaps.push("setup link issued but the requested administrator has not completed setup");
  } else {
    if (!flow.performed_by || !flow.evidence_ref) gaps.push("completed setup needs performed_by and evidence_ref");
    if (!ISO(flow.completed_at) || Date.parse(flow.completed_at) > now.getTime()) gaps.push("completed_at is missing or in the future");
    if (flow.password_set_by !== "account_owner") problems.push("password_set_by must be account_owner: the password is set by its owner through the normal setup flow, never by a script or another person.");
    const after = section.post_setup || {};
    if (after.observed_role !== TOP_LEVEL_ADMIN_ROLE) problems.push(`Observed role after setup is "${after.observed_role ?? "not recorded"}", expected "${TOP_LEVEL_ADMIN_ROLE}".`);
    if (after.observed_active !== true) problems.push("The new account is not recorded as active.");
    if (!Number.isInteger(after.active_admin_count_after) || (preflight && after.active_admin_count_after < preflight.active_admin_count_before)) {
      problems.push("active_admin_count_after is missing or lower than before.");
    }
  }
  if (problems.length) return { status: "fail", detail: problems.join(" ") };
  if (gaps.length) return { status: "blocked", detail: `Pending, not claimed: ${gaps.join("; ")}.` };
  return { status: "pass", detail: "Admin role verified after account setup by its owner (evidence supplied, not independently observed by this checker)." };
}

export function renderAdminRunbook() {
  return [
    "PRODUCTION ADMIN ONBOARDING (print only; nothing here is executed)",
    "",
    `Role to grant: "${TOP_LEVEL_ADMIN_ROLE}". It is the checked-in top-level role (permissions.js roles.ADMIN). Do not create or request a Super Admin.`,
    "",
    "1. Read-only preflight, run by an operator who already holds production access (never by this tool):",
    "     cd orac-backend",
    "     INSPECT_ADMIN_EMAIL='<requested-admin-email>' node scripts/inspect-admin-access.js   # DATABASE_URL comes from the operator's secret store",
    "   Record active_admin_count_before and a reference to the saved output. The script runs in a read-only transaction.",
    "2. The existing production Admin signs in to the portal and uses the normal account setup / access request flow",
    "   (manageUsers and viewAccessRequests are Admin-only in permissions.js). Menu labels were not verifiable from the supplied files.",
    "3. The requested administrator opens the setup link and chooses their own password. No one else sees or sets it,",
    "   and no script in this repository accepts, stores or prints a password.",
    "4. Re-run step 1 and confirm the account is active with role Admin. Record observed_role, observed_active and active_admin_count_after.",
    "5. Add the admin_onboarding section to the release evidence (setup_flow.status: completed, password_set_by: account_owner).",
    "   Until then the checker reports this item as blocked, never as passed.",
    "",
    "Mapping from the inspect-admin-access.js output to the evidence fields was not checked: src/adminAccessSummary.js was not in the supplied files."
  ].join("\n");
}
