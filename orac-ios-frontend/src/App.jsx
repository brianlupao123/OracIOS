import { procurementEnabled } from "./procurementFlags.js";
import { fleetHseEnabled } from "./fleetAndHseFlags.js";
import { artisanVaultEnabled } from "./artisanFlags.js";
import { surveysEnabled } from "./surveyFlags.js";
import { feedbackAndQrEnabled } from "./feedbackFlags.js";
import { iotAndSyncEnabled } from "./iotAndSyncFlags.js";
import React, { lazy, Suspense, useEffect, useState } from "react";
import { createDemoWindow, demoAvailable } from "./stagingDemo.js";
import { Routes, Route, Navigate, useNavigate } from "react-router-dom";
import { auth, onSessionExpired, uatState } from "./api/client.js";
import { canAccessRoute } from "./accessPolicy.js";
import LoginPage from "./pages/LoginPage.jsx";
import LandingPage from "./pages/LandingPage.jsx";
import ForgotPassword from "./pages/ForgotPassword.jsx";
import ResetPassword from "./pages/ResetPassword.jsx";
import RequestAccess from "./pages/RequestAccess.jsx";
import EnrollmentPage from "./pages/EnrollmentPage.jsx";
import PortalLayout from "./layouts/PortalLayout.jsx";
import AccessDeniedPage from "./pages/AccessDeniedPage.jsx";

import { PageLoadingSkeleton } from "./components/PageStates.jsx";

const AttendancePage = lazy(() => import("./pages/AttendancePage.jsx"));
const InternalRequestsPage = lazy(() => import("./pages/InternalRequestsPage.jsx"));
const InternalMeetingsPage = lazy(() => import("./pages/InternalMeetingsPage.jsx"));
const DashboardPage = lazy(() => import("./pages/DashboardPage.jsx"));
const WorksheetsPage = lazy(() => import("./pages/WorksheetsPage.jsx"));
const InventoryPage = lazy(() => import("./pages/InventoryPage.jsx"));
const ProcurementPage = lazy(() => import("./pages/ProcurementPage.jsx"));
const FleetManagementPage = lazy(() => import("./pages/FleetManagementPage.jsx"));
const HseCompliancePage = lazy(() => import("./pages/HseCompliancePage.jsx"));
const ArtisanVaultPage = lazy(() => import("./pages/ArtisanVaultPage.jsx"));
const VirtualSurveysPage = lazy(() => import("./pages/VirtualSurveysPage.jsx"));
const ClientFeedbackPage = lazy(() => import("./pages/ClientFeedbackPage.jsx"));
const QrToolsPage = lazy(() => import("./pages/QrToolsPage.jsx"));
const PlantTelemetryPage = lazy(() => import("./pages/PlantTelemetryPage.jsx"));
const ReportsPage = lazy(() => import("./pages/ReportsPage.jsx"));
const AdminPage = lazy(() => import("./pages/AdminPage.jsx"));
const ImporterPage = lazy(() => import("./pages/ImporterPage.jsx"));
const ClientPortalPage = lazy(() => import("./pages/ClientPortalPage.jsx"));
const ServiceRequestTriagePage = lazy(() => import("./pages/ServiceRequestTriagePage.jsx"));
const QuotationsPage = lazy(() => import("./pages/QuotationsPage.jsx"));
const FinanceCommercialPage = lazy(() => import("./pages/FinanceCommercialPage.jsx"));
const KioskModePage = lazy(() => import("./pages/KioskModePage.jsx"));
const ContractsPage = lazy(() => import("./pages/ContractsPage.jsx"));
const OperationalDataPage = lazy(() => import("./pages/OperationalDataPage.jsx"));
const DocumentsPage = lazy(() => import("./pages/DocumentsPage.jsx"));
const DailyTimesheetPage = lazy(() => import("./pages/DailyTimesheetPage.jsx"));
const ContractorLogPage = lazy(() => import("./pages/ContractorLogPage.jsx"));
const DailyTimesheetPrintPage = lazy(() => import("./pages/DailyTimesheetPrintPage.jsx"));
const ContractorLogPrintPage = lazy(() => import("./pages/ContractorLogPrintPage.jsx"));
const WorksheetRegisterPage = lazy(() => import("./pages/WorksheetRegisterPage.jsx"));
const TimesheetWorkflowPage = lazy(() => import("./pages/TimesheetWorkflowPage.jsx"));
const WorksheetRegisterPrintPage = lazy(() => import("./pages/WorksheetRegisterPrintPage.jsx"));
const LegacyHistoryPage = lazy(() => import("./pages/LegacyHistoryPage.jsx"));
const DispatchJobCardPage = lazy(() => import("./pages/DispatchJobCardPage.jsx"));
const DispatchIndexPage = lazy(() => import("./pages/DispatchIndexPage.jsx"));
const InvoiceReadinessPage = lazy(() => import("./pages/InvoiceReadinessPage.jsx"));
const StaffIdCardPrintPage = lazy(() => import("./pages/StaffIdCardPrintPage.jsx"));

function GuardedRoute({ user, path, children }) {
  if (!canAccessRoute(user.role, path)) return <AccessDeniedPage />;
  return <Suspense fallback={<PageLoadingSkeleton label="Loading page" />}>{children}</Suspense>;
}

export default function App() {
  const [user, setUser] = useState(auth.getCachedUser());
  const navigate = useNavigate();
  const [vault] = useState(() => demoAvailable(window.location.origin, import.meta.env.VITE_API_BASE_URL) ? createDemoWindow() : null);
  const [deadline, setDeadline] = useState(0);
  function clearDemo() {
    vault?.clear();
    setDeadline(0);
  }
  useEffect(() => {
    if (!deadline) return;
    const timer = setTimeout(clearDemo, Math.max(0, deadline - Date.now()));
    window.addEventListener("pagehide", clearDemo);
    window.addEventListener("storage", clearDemo);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", clearDemo);
      window.removeEventListener("storage", clearDemo);
    };
  }, [deadline]);
  function switchDemo() {
    if (!vault?.read()) { clearDemo(); return; }
    auth.logout();
    setUser(null);
    navigate("/login", { replace: true });
  }
  const demo = vault && { active: Boolean(deadline), read: vault.read, clear: clearDemo,
    start: value => setDeadline(vault.start(value)) };
  const [checking, setChecking] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);

  useEffect(() => {
    auth.restoreSession().then((restored) => {
      setUser(restored);
      setChecking(false);
    });
  }, []);

  useEffect(() => {
    return onSessionExpired(() => {
      clearDemo();
      setUser(null);
      setChecking(false);
      setSessionExpired(true);
    });
  }, []);

  useEffect(() => {
    // Test-only, UAT-closure capture: after the real session restore check
    // has settled, replay the app's own real session-expiry pathway (see
    // client.js uatState.simulateSessionExpired). A no-op unless the build
    // was produced with VITE_UAT_STATE_MODE=true and the page was opened
    // with ?uatState=session-expired.
    if (!checking && uatState.isEnabled() && uatState.mode() === "session-expired") {
      uatState.simulateSessionExpired();
    }
  }, [checking]);

  if (checking) {
    return <div className="p-8 text-orac-slate">Loading Orac-IOS...</div>;
  }

  if (!user) {
    // NEW — Phase 6: forgot/reset password and request-access must be
    // reachable while logged out. Previously "*" caught every path and
    // always rendered LoginPage, which would have swallowed these too.
    return (
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/login" element={<LoginPage demo={demo} onLogin={(nextUser) => { setSessionExpired(false); setUser(nextUser); }} sessionExpired={sessionExpired} />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/request-access" element={<RequestAccess />} />
        <Route path="/enroll" element={<EnrollmentPage />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  return (
    <Routes>
      <Route path="/daily-timesheets/:id/print" element={<GuardedRoute user={user} path="/daily-timesheets"><DailyTimesheetPrintPage /></GuardedRoute>} />
      <Route path="/contractor-logs/:id/print" element={<GuardedRoute user={user} path="/contractor-logs"><ContractorLogPrintPage /></GuardedRoute>} />
      <Route path="/monthly-worksheets/:id/print" element={<GuardedRoute user={user} path="/monthly-worksheets"><WorksheetRegisterPrintPage /></GuardedRoute>} />
      {/* Staff ID Card view is a per-record permission (self, or manageUsers), not a per-role page
          — the server is the real gate, so every authenticated role may load this route. */}
      <Route path="/staff-id-card/:id" element={<Suspense fallback={<PageLoadingSkeleton label="Loading page" />}><StaffIdCardPrintPage /></Suspense>} />
      <Route path="/*" element={
        <PortalLayout user={user} onSwitchDemo={deadline ? switchDemo : null} onLogout={() => { clearDemo(); auth.logout(); setUser(null); }}>
          <Routes>
        <Route path="/" element={
          <Suspense fallback={<PageLoadingSkeleton label="Loading dashboard" />}>
            <DashboardPage user={user} />
          </Suspense>
        } />
        <Route path="/portal" element={<GuardedRoute user={user} path="/portal"><ClientPortalPage /></GuardedRoute>} />
        <Route path="/service-requests" element={<GuardedRoute user={user} path="/service-requests"><ServiceRequestTriagePage canDraftQuote={user.role === "Sales"} /></GuardedRoute>} />
        <Route path="/quotations" element={<GuardedRoute user={user} path="/quotations"><QuotationsPage user={user} /></GuardedRoute>} />
        <Route path="/finance" element={<GuardedRoute user={user} path="/finance"><FinanceCommercialPage user={user} /></GuardedRoute>} />
        <Route path="/internal-requests" element={<GuardedRoute user={user} path="/internal-requests"><InternalRequestsPage user={user} /></GuardedRoute>} />
        <Route path="/internal-meetings" element={<GuardedRoute user={user} path="/internal-meetings"><InternalMeetingsPage key={user.id} user={user} /></GuardedRoute>} />
        <Route path="/worksheets" element={<GuardedRoute user={user} path="/worksheets"><WorksheetsPage user={user} /></GuardedRoute>} />
        <Route path="/timesheets" element={<Navigate to="/worksheets" replace />} />
        <Route path="/monthly-worksheets" element={<GuardedRoute user={user} path="/monthly-worksheets"><WorksheetRegisterPage user={user} /></GuardedRoute>} />
        <Route path="/timesheet-workflow" element={<GuardedRoute user={user} path="/timesheet-workflow"><TimesheetWorkflowPage user={user} /></GuardedRoute>} />
        <Route path="/legacy-history" element={<GuardedRoute user={user} path="/legacy-history"><LegacyHistoryPage /></GuardedRoute>} />
        <Route path="/daily-timesheets" element={<GuardedRoute user={user} path="/daily-timesheets"><DailyTimesheetPage user={user} /></GuardedRoute>} />
        <Route path="/contractor-logs" element={<GuardedRoute user={user} path="/contractor-logs"><ContractorLogPage user={user} /></GuardedRoute>} />
        <Route path="/kiosk" element={<GuardedRoute user={user} path="/kiosk"><KioskModePage user={user} /></GuardedRoute>} />
        <Route path="/attendance" element={<GuardedRoute user={user} path="/attendance"><AttendancePage user={user} /></GuardedRoute>} />
        <Route path="/contracts" element={<GuardedRoute user={user} path="/contracts"><ContractsPage user={user} /></GuardedRoute>} />
        <Route path="/inventory" element={<GuardedRoute user={user} path="/inventory"><InventoryPage user={user} /></GuardedRoute>} />
        {procurementEnabled() && (
          <Route path="/procurement" element={<GuardedRoute user={user} path="/procurement"><ProcurementPage user={user} /></GuardedRoute>} />
        )}
        {fleetHseEnabled() && (
          <>
            <Route path="/fleet" element={<GuardedRoute user={user} path="/fleet"><FleetManagementPage user={user} /></GuardedRoute>} />
            <Route path="/hse" element={<GuardedRoute user={user} path="/hse"><HseCompliancePage user={user} /></GuardedRoute>} />
          </>
        )}
        {artisanVaultEnabled() && (
          <Route path="/artisans" element={<GuardedRoute user={user} path="/artisans"><ArtisanVaultPage user={user} /></GuardedRoute>} />
        )}
        {surveysEnabled() && (
          <Route path="/surveys" element={<GuardedRoute user={user} path="/surveys"><VirtualSurveysPage user={user} /></GuardedRoute>} />
        )}
        {feedbackAndQrEnabled() && (
          <>
            <Route path="/feedback" element={<GuardedRoute user={user} path="/feedback"><ClientFeedbackPage user={user} /></GuardedRoute>} />
            <Route path="/qr-tools" element={<GuardedRoute user={user} path="/qr-tools"><QrToolsPage user={user} /></GuardedRoute>} />
          </>
        )}
        {iotAndSyncEnabled() && (
          <Route path="/telemetry" element={<GuardedRoute user={user} path="/telemetry"><PlantTelemetryPage user={user} /></GuardedRoute>} />
        )}
        <Route path="/reports" element={<GuardedRoute user={user} path="/reports"><ReportsPage user={user} /></GuardedRoute>} />
        <Route path="/job-cards" element={<GuardedRoute user={user} path="/job-cards"><DispatchIndexPage user={user} path="/job-cards" /></GuardedRoute>} />
        <Route path="/invoice-readiness" element={<GuardedRoute user={user} path="/invoice-readiness"><DispatchIndexPage user={user} path="/invoice-readiness" /></GuardedRoute>} />
        <Route path="/job-cards/:id" element={<GuardedRoute user={user} path="/job-cards"><DispatchJobCardPage user={user} /></GuardedRoute>} />
        <Route path="/invoice-readiness/:id" element={<GuardedRoute user={user} path="/invoice-readiness"><InvoiceReadinessPage user={user} /></GuardedRoute>} />
        <Route path="/operational-data" element={<GuardedRoute user={user} path="/operational-data"><OperationalDataPage user={user} /></GuardedRoute>} />
        <Route path="/documents" element={<GuardedRoute user={user} path="/documents"><DocumentsPage user={user} /></GuardedRoute>} />
        <Route path="/admin" element={<GuardedRoute user={user} path="/admin"><AdminPage user={user} /></GuardedRoute>} />
        <Route path="/imports" element={<GuardedRoute user={user} path="/imports"><ImporterPage user={user} /></GuardedRoute>} />
        <Route path="*" element={<AccessDeniedPage />} />
          </Routes>
        </PortalLayout>
      } />
    </Routes>
  );
}
