import { createContext, useContext, useEffect, useMemo, useRef } from "react";
import { artisans, collections, fleet, hse, procurement, summary } from "../../api/client.js";
import { canAccessRoute } from "../../accessPolicy.js";
import { loadSpecialistDashboardMetrics } from "../../lib/specialistDashboardMetrics.js";
import { ROLE_DASHBOARDS, getDashboardActions } from "./roleDashboardModel.js";
import { useDashboardRead } from "./useDashboardRead.js";

const SPECIALIST_SUMMARY_READERS = {
  "/procurement": () => procurement.getSummary(),
  "/fleet": () => fleet.getSummary(),
  "/hse": () => hse.getSummary(),
  "/artisans": () => artisans.getSummary()
};
const SPECIALIST_PATHS = {
  "Procurement & Stores": "/procurement",
  "Fleet & Facilities": "/fleet",
  "HSE & Quality": "/hse",
  "Human Resources": "/artisans"
};

async function readAccessRequests() {
  const rows = await collections.list("access_requests");
  if (!Array.isArray(rows)) throw new Error("Invalid access request response");
  return rows.filter((request) => request.status === "Pending").length;
}

export const DashboardReadsContext = createContext(null);
export const useSharedDashboardReads = () => useContext(DashboardReadsContext);

export function usePortalDashboardReads(role, pathname) {
  const model = ROLE_DASHBOARDS[role];
  const actions = model && getDashboardActions(role, [...model.needsYou, ...model.next]);
  const hasSidebarCounts = actions?.some(({ count, route }) => count && !route.includes("#"));
  const shouldRead = pathname === "/" || hasSidebarCounts;
  const specialistPath = SPECIALIST_PATHS[role];
  const readSpecialist = useMemo(() => {
    if (!specialistPath || !canAccessRoute(role, specialistPath)) return null;
    return async () => {
      const metrics = await loadSpecialistDashboardMetrics(role, (path) => canAccessRoute(role, path), SPECIALIST_SUMMARY_READERS);
      if (Object.keys(metrics).length === 0) throw new Error("Specialist summary unavailable");
      return metrics;
    };
  }, [role, specialistPath]);
  const statsRead = useDashboardRead(shouldRead && !specialistPath ? summary.get : null);
  const specialistRead = useDashboardRead(shouldRead ? readSpecialist : null);
  const accessRead = useDashboardRead(role === "Admin" ? readAccessRequests : null);

  const previousPath = useRef(pathname);
  const retrySummary = statsRead.retry;
  const retrySpecialist = specialistRead.retry;
  const retryAccess = accessRead.retry;
  useEffect(() => {
    if (hasSidebarCounts && pathname === "/" && previousPath.current !== "/") {
      retrySummary?.();
      retrySpecialist?.();
      retryAccess?.();
    }
    previousPath.current = pathname;
  }, [hasSidebarCounts, pathname, retrySummary, retrySpecialist, retryAccess]);

  return {
    statsRead,
    specialistRead,
    accessRead,
    counts: { ...statsRead.value, ...specialistRead.value, accessRequests: accessRead.value }
  };
}
