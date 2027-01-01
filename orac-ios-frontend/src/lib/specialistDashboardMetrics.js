const SUMMARY_BY_ROLE = {
  "Procurement & Stores": {
    path: "/procurement",
    metrics: { pendingRequisitions: "pending_prs" }
  },
  "Fleet & Facilities": {
    path: "/fleet",
    metrics: { fleetVehicles: "total_vehicles", maintenanceVehicles: "maintenance_vehicles", activeTrips: "active_trips" }
  },
  "HSE & Quality": {
    path: "/hse",
    metrics: { passedPpeInspections: "passed_ppe_inspections", openIncidents: "open_incidents" }
  },
  "Human Resources": {
    path: "/artisans",
    metrics: { qualifications: "total_qualifications", expiringQualifications: "expiring_urgent_30" }
  }
};

export async function loadSpecialistDashboardMetrics(role, canRead, readers) {
  if (!Object.hasOwn(SUMMARY_BY_ROLE, role)) return {};

  const { path, metrics } = SUMMARY_BY_ROLE[role];
  if (!canRead(path)) return {};

  try {
    const summary = await readers[path]();
    const counts = {};
    for (const [name, field] of Object.entries(metrics)) {
      const value = summary?.[field];
      if (Number.isSafeInteger(value) && value >= 0) counts[name] = value;
    }
    return counts;
  } catch {
    // A specialist summary failure must not take down the rest of the dashboard.
    return {};
  }
}
