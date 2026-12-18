// Feature-gated and specialist-role destinations for the ORAC Guide (lane 03).
//
// DESTINATIONS in aiWorkflowKnowledge.js mirrors the frontend route contract for
// the original eight roles and is asserted key-for-key by existing tests. The
// four specialist roles and feature-flagged routes live here and are consulted
// by authorizeDestination() only when the main table has no answer.
//
// Rules (mirror orac-ios-frontend/src/accessPolicy.js canAccessRoute):
//   * A feature route is linkable only when its feature is enabled AND the role
//     is listed. The default resolver is CLOSED: with none installed, no
//     feature link is ever offered.
//   * /attendance, /imports and /internal-meetings are never linkable (owner
//     approval pending).
//   * Pure and read-only. The frontend re-checks canAccessRoute before render.

export const SPECIALIST_ROLES = Object.freeze({
  HUMAN_RESOURCES: "Human Resources",
  PROCUREMENT_STORES: "Procurement & Stores",
  FLEET_FACILITIES: "Fleet & Facilities",
  HSE_QUALITY: "HSE & Quality"
});

const S = SPECIALIST_ROLES;
const SPECIALISTS = Object.freeze(Object.values(S));

export const GUIDE_FEATURES = Object.freeze(["procurement", "fleetHse", "artisanVault"]);
export const GUIDE_EXEMPT_PATHS = Object.freeze(["/attendance", "/imports", "/internal-meetings"]);

export const GUIDE_FEATURE_DESTINATIONS = Object.freeze({
  procurement: { path: "/procurement", label: "Procurement", feature: "procurement", roles: ["Admin", "Management", "Operations", "Finance", S.PROCUREMENT_STORES] },
  fleet: { path: "/fleet", label: "Fleet Logistics", feature: "fleetHse", roles: ["Admin", "Management", "Operations", "Supervisor", "Finance", S.FLEET_FACILITIES] },
  hse: { path: "/hse", label: "HSE Compliance", feature: "fleetHse", roles: ["Admin", "Management", "Operations", "Supervisor", "Technician", S.HSE_QUALITY] },
  artisans: { path: "/artisans", label: "Artisan Vault", feature: "artisanVault", roles: ["Admin", "Management", "Operations", "Supervisor", "Technician", S.HUMAN_RESOURCES] }
});

export const GUIDE_SPECIALIST_SHARED = Object.freeze({
  dashboard: { path: "/", label: "Dashboard", roles: SPECIALISTS },
  operationalData: { path: "/operational-data", label: "Operational Data", roles: SPECIALISTS },
  documents: { path: "/documents", label: "Documents", roles: SPECIALISTS }
});

let resolver = () => false;

// The host installs the real flag reader. Anything other than `true` (including a throw) is disabled.
export function setGuideFeatureResolver(fn) {
  resolver = typeof fn === "function" ? fn : () => false;
}

export function guideFeatureEnabled(feature) {
  if (!GUIDE_FEATURES.includes(feature)) return false;
  try { return resolver(feature) === true; } catch { return false; }
}

export function withGuideFeatures(map, fn) {
  const previous = resolver;
  resolver = (feature) => map?.[feature] === true;
  try { return fn(); } finally { resolver = previous; }
}

export function authorizeGuideDestination(actor, destinationId) {
  if (!actor?.is_active || typeof destinationId !== "string") return null;
  if (Object.hasOwn(GUIDE_FEATURE_DESTINATIONS, destinationId)) {
    const destination = GUIDE_FEATURE_DESTINATIONS[destinationId];
    if (GUIDE_EXEMPT_PATHS.includes(destination.path)) return null;
    if (!destination.roles.includes(actor.role) || !guideFeatureEnabled(destination.feature)) return null;
    return { id: destinationId, path: destination.path, label: destination.label };
  }
  if (Object.hasOwn(GUIDE_SPECIALIST_SHARED, destinationId)) {
    const destination = GUIDE_SPECIALIST_SHARED[destinationId];
    if (!destination.roles.includes(actor.role)) return null;
    return { id: destinationId, path: destination.path, label: destination.label };
  }
  return null;
}
