import { fleetHseEnabled } from "./fleetAndHseFlags.js";
import { procurementEnabled } from "./procurementFlags.js";
import { artisanVaultEnabled } from "./artisanFlags.js";
import { surveysEnabled } from "./surveyFlags.js";
import { feedbackAndQrEnabled } from "./feedbackFlags.js";
import { iotAndSyncEnabled } from "./iotAndSyncFlags.js";
import { ROLES, canAccessRoute, visibleNavigationGroups } from "./accessPolicy.js";

// Sidebar and Mobile Drawer navigation model.
//
// accessPolicy.js stays the single source of truth for who may open a route.
// This module decides how the sidebar and hamburger drawer present what a role
// is authorized to open: it cleanly organizes menus into logical operational
// categories per role, attaches sub-filters to Timesheets, and adds entries
// for pages like Contracts and Kiosk. Every entry is strictly verified with
// canAccessRoute, so nothing here can widen access to any route.

export const TIMESHEET_STATUS_FILTERS = Object.freeze([
  { key: "all", label: "All Timesheets" },
  { key: "Draft", label: "Draft" },
  { key: "Submitted", label: "Awaiting client" },
  { key: "Client_Acknowledged", label: "Awaiting Supervisor" },
  { key: "Supervisor_Approved", label: "Approved" },
  { key: "Returned_For_Correction", label: "Returned" }
]);

// Pages that exist and are role-gated but were not reachable from the default menu.
const EXTRA_ITEMS = Object.freeze([
  { groupId: "commercial", path: "/contracts", label: "Contracts" },
  { groupId: "paper-records", path: "/daily-timesheets", label: "Daily Time Sheets (legacy)" },
  { groupId: "paper-records", path: "/contractor-logs", label: "Contractor Logs" },
  { groupId: "field-work", path: "/kiosk", label: "Kiosk mode" },
  { groupId: "field-work", path: "/attendance", label: "Attendance" }
]);

const PRESENTATION_ORDER = Object.freeze([
  {
    id: "workspace",
    label: "Workspace",
    paths: ["/", "/internal-meetings", "/operational-data", "/documents", "/imports", "/admin"]
  },
  {
    id: "commercial",
    label: "Commercial",
    paths: [
      "/quotations", "/contracts", "/finance", "/invoice-readiness", "/internal-requests", "/service-requests", "/portal",
      ...(surveysEnabled() ? ["/surveys"] : []),
      ...(feedbackAndQrEnabled() ? ["/feedback"] : [])
    ]
  },
  {
    id: "field-work",
    label: "Field Work",
    paths: [
      "/job-cards",
      "/worksheets",
      "/monthly-worksheets",
      "/timesheet-workflow",
      "/kiosk",
      "/attendance"
    ]
  },
  {
    id: "safety-assets",
    label: "Safety and Assets",
    paths: [
      ...(fleetHseEnabled() ? ["/fleet", "/hse"] : []),
      ...(artisanVaultEnabled() ? ["/artisans"] : []),
      ...(feedbackAndQrEnabled() ? ["/qr-tools"] : []),
      ...(iotAndSyncEnabled() ? ["/telemetry"] : [])
    ]
  },
  {
    id: "inventory",
    label: "Inventory",
    paths: procurementEnabled() ? ["/inventory", "/procurement"] : ["/inventory"]
  },
  {
    id: "reports",
    label: "Reports",
    paths: ["/reports"]
  },
  {
    id: "paper-records",
    label: "Paper records",
    paths: ["/daily-timesheets", "/contractor-logs"]
  }
]);

// Proposed order from the v7 role specifications. Workspace stays first so that
// both the drawer and bottom tabs consistently lead with Dashboard.
const ROLE_GROUP_ORDER = {
  [ROLES.MANAGEMENT]: ["commercial", "reports", "field-work", "safety-assets", "inventory"],
  [ROLES.OPERATIONS]: ["field-work", "commercial", "safety-assets", "inventory", "reports"],
  [ROLES.FINANCE]: ["commercial", "inventory", "reports", "safety-assets", "field-work"],
  [ROLES.SALES]: ["commercial", "field-work", "reports", "inventory", "safety-assets"],
  [ROLES.SUPERVISOR]: ["field-work", "safety-assets", "reports", "commercial"],
  [ROLES.TECHNICIAN]: ["field-work", "commercial", "safety-assets"],
  "Procurement & Stores": ["inventory"],
  "Fleet & Facilities": ["safety-assets"],
  "HSE & Quality": ["safety-assets"],
  "Human Resources": ["safety-assets"]
};

const ROLE_FIRST_DESTINATIONS = {
  [ROLES.ADMIN]: ["/admin"],
  [ROLES.MANAGEMENT]: ["/quotations", "/invoice-readiness"],
  [ROLES.OPERATIONS]: ["/job-cards", "/service-requests"],
  [ROLES.FINANCE]: ["/finance", "/procurement"],
  [ROLES.SALES]: ["/quotations", "/service-requests"],
  [ROLES.SUPERVISOR]: ["/worksheets"],
  [ROLES.TECHNICIAN]: ["/job-cards"],
  [ROLES.CLIENT_VIEWER]: ["/portal"],
  "Procurement & Stores": ["/procurement"]
};

const ADMIN_TOOLS = ["/imports", "/operational-data", "/qr-tools"];

// Presentation only: related small groups share one heading so most roles see five groups or fewer.
// A merged group takes the place of its first member in the role's order and keeps that member's
// first link first, so the phone tabs open the same pages. When only one member is present the
// group is left exactly as it was. Nothing here adds or removes a link.
const MERGED_GROUPS = Object.freeze([
  // Same heading as the unmerged group, so every role sees one name for it (decision 23 Dec).
  { id: "safety-assets", label: "Safety and Assets", members: ["safety-assets", "inventory"] },
  { id: "reports", label: "Reports and records", members: ["reports", "office", "paper-records"] }
]);

function mergeRelatedGroups(groups) {
  const merged = [];
  const byId = new Map();
  for (const group of groups) {
    const spec = MERGED_GROUPS.find(({ members }) => members.includes(group.id));
    if (!spec) { merged.push(group); continue; }
    const existing = byId.get(spec.id);
    if (existing) { existing.parts.push(group); continue; }
    const entry = { spec, parts: [group] };
    byId.set(spec.id, entry);
    merged.push(entry);
  }
  return merged.map((entry) => {
    if (!entry.spec) return entry;
    const [first, ...rest] = entry.parts;
    if (!rest.length) return first;
    // The first member keeps its links first; the others follow in the declared member order.
    rest.sort((a, b) => entry.spec.members.indexOf(a.id) - entry.spec.members.indexOf(b.id));
    return { id: entry.spec.id, label: entry.spec.label, items: [first, ...rest].flatMap((group) => group.items) };
  });
}

// A role whose only "Commercial" link is Internal Requests sees that group named for what it holds.
function nameRequestOnlyGroup(group) {
  return group.id === "commercial" && group.items.every(({ path }) => path === "/internal-requests")
    ? { ...group, label: "Requests" }
    : group;
}

function putFirst(items, order, key) {
  const preferred = order.map((value) => items.find((item) => key(item) === value)).filter(Boolean);
  return [...preferred, ...items.filter((item) => !preferred.includes(item))];
}

function withChildren(item) {
  if (item.path !== "/worksheets") return item;
  return {
    ...item,
    children: TIMESHEET_STATUS_FILTERS.map(({ key, label }) => ({
      key,
      label,
      path: item.path,
      search: key === "all" ? "" : `?status=${key}`
    }))
  };
}

export function sidebarGroups(role) {
  // Collect all policy-allowed items from visibleNavigationGroups(role)
  const policyGroups = visibleNavigationGroups(role);
  // The HR policy already groups staff, requests and reports by task.
  if (role === "Human Resources") return policyGroups;
  const itemMap = new Map();

  for (const group of policyGroups) {
    for (const item of group.items) {
      itemMap.set(item.path, item);
    }
  }

  // Include role-gated extra items if allowed
  for (const extra of EXTRA_ITEMS) {
    if (canAccessRoute(role, extra.path) && !itemMap.has(extra.path)) {
      itemMap.set(extra.path, { path: extra.path, label: extra.label });
    }
  }

  const adminTools = role === ROLES.ADMIN ? ADMIN_TOOLS : [];
  const first = ["/", ...(ROLE_FIRST_DESTINATIONS[role] ?? [])];
  const orderedGroups = putFirst(PRESENTATION_ORDER, ["workspace", ...(ROLE_GROUP_ORDER[role] ?? [])], (group) => group.id);
  const groups = [];
  for (const { id, label, paths } of orderedGroups) {
    const items = paths.filter((path) => itemMap.has(path) && !adminTools.includes(path))
      .map((path) => withChildren(itemMap.get(path)));
    if (items.length) groups.push({ id, label, items: putFirst(items, first, (item) => item.path) });
  }

  const officeGroup = policyGroups.find(group => group.id === "office");
  if (officeGroup) groups.push(officeGroup);
  // Admin's infrequent tools stay in their own last group (see groupedNavigation.test.js).
  const tools = adminTools.filter((path) => itemMap.has(path)).map((path) => itemMap.get(path));
  const withTools = (list) => (tools.length ? [...list, { id: "more-tools", label: "More tools", items: tools }] : list);
  const separate = withTools(groups.map(nameRequestOnlyGroup));
  const merged = withTools(mergeRelatedGroups(groups).map(nameRequestOnlyGroup));
  // The phone tab bar opens the first link of the first four groups (PortalLayout). Merge only when every
  // tab stays the same, so a role with few groups never loses a tab (e.g. Finance's Bills tab).
  const tabs = (list) => list.slice(0, 4).map((group) => group.items[0].path).join(" ");
  return tabs(merged) === tabs(separate) ? merged : separate;
}
