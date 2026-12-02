import { procurementEnabled } from "./procurementFlags.js";
import { fleetHseEnabled } from "./fleetAndHseFlags.js";
import { artisanVaultEnabled } from "./artisanFlags.js";
import { surveysEnabled } from "./surveyFlags.js";
import { feedbackAndQrEnabled } from "./feedbackFlags.js";
import { iotAndSyncEnabled } from "./iotAndSyncFlags.js";
import React, { useEffect, useState } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { auth, onSessionExpired, uatState } from "./api/client.js";
import { canAccessRoute } from "./accessPolicy.js";
import LoginPage from "./pages/LoginPage.jsx";
import LandingPage from "./pages/LandingPage.jsx";
import ForgotPassword from "./pages/ForgotPassword.jsx";
import ResetPassword from "./pages/ResetPassword.jsx";
import RequestAccess from "./pages/RequestAccess.jsx";
import EnrollmentPage from "./pages/EnrollmentPage.jsx";
import DashboardPage from "./pages/DashboardPage.jsx";
import WorksheetsPage from "./pages/WorksheetsPage.jsx";
import InventoryPage from "./pages/InventoryPage.jsx";
import ProcurementPage from "./pages/ProcurementPage.jsx";
import FleetManagementPage from "./pages/FleetManagementPage.jsx";
import HseCompliancePage from "./pages/HseCompliancePage.jsx";
import ArtisanVaultPage from "./pages/ArtisanVaultPage.jsx";
import VirtualSurveysPage from "./pages/VirtualSurveysPage.jsx";
import ClientFeedbackPage from "./pages/ClientFeedbackPage.jsx";
import QrToolsPage from "./pages/QrToolsPage.jsx";
import PlantTelemetryPage from "./pages/PlantTelemetryPage.jsx";
import ReportsPage from "./pages/ReportsPage.jsx";
import AdminPage from "./pages/AdminPage.jsx";
import ImporterPage from "./pages/ImporterPage.jsx";
import ClientPortalPage from "./pages/ClientPortalPage.jsx";
import ServiceRequestTriagePage from "./pages/ServiceRequestTriagePage.jsx";
import QuotationsPage from "./pages/QuotationsPage.jsx";
import FinanceCommercialPage from "./pages/FinanceCommercialPage.jsx";
import InternalRequestsPage from "./pages/InternalRequestsPage.jsx";
import KioskModePage from "./pages/KioskModePage.jsx";
import AttendancePage from "./pages/AttendancePage.jsx";
import ContractsPage from "./pages/ContractsPage.jsx";
import PortalLayout from "./layouts/PortalLayout.jsx";
import AccessDeniedPage from "./pages/AccessDeniedPage.jsx";
import OperationalDataPage from "./pages/OperationalDataPage.jsx";
import DocumentsPage from "./pages/DocumentsPage.jsx";
import DailyTimesheetPage from "./pages/DailyTimesheetPage.jsx";
import ContractorLogPage from "./pages/ContractorLogPage.jsx";
import DailyTimesheetPrintPage from "./pages/DailyTimesheetPrintPage.jsx";
import ContractorLogPrintPage from "./pages/ContractorLogPrintPage.jsx";
import WorksheetRegisterPage from "./pages/WorksheetRegisterPage.jsx";
import TimesheetWorkflowPage from "./pages/TimesheetWorkflowPage.jsx";
import WorksheetRegisterPrintPage from "./pages/WorksheetRegisterPrintPage.jsx";
import LegacyHistoryPage from "./pages/LegacyHistoryPage.jsx";
import DispatchJobCardPage from "./pages/DispatchJobCardPage.jsx";
import DispatchIndexPage from "./pages/DispatchIndexPage.jsx";
import InvoiceReadinessPage from "./pages/InvoiceReadinessPage.jsx";

function GuardedRoute({ user, path, children }) {
  return canAccessRoute(user.role, path) ? children : <AccessDeniedPage />;
}

export default function App() {
  const [user, setUser] = useState(auth.getCachedUser());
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
        <Route path="/login" element={<LoginPage onLogin={(nextUser) => { setSessionExpired(false); setUser(nextUser); }} sessionExpired={sessionExpired} />} />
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
      <Route path="/*" element={
        <PortalLayout user={user} onLogout={() => { auth.logout(); setUser(null); }}>
          <Routes>
        <Route path="/" element={<DashboardPage user={user} />} />
        <Route path="/portal" element={<GuardedRoute user={user} path="/portal"><ClientPortalPage /></GuardedRoute>} />
        <Route path="/service-requests" element={<GuardedRoute user={user} path="/service-requests"><ServiceRequestTriagePage /></GuardedRoute>} />
        <Route path="/quotations" element={<GuardedRoute user={user} path="/quotations"><QuotationsPage user={user} /></GuardedRoute>} />
        <Route path="/finance" element={<GuardedRoute user={user} path="/finance"><FinanceCommercialPage user={user} /></GuardedRoute>} />
        <Route path="/internal-requests" element={<GuardedRoute user={user} path="/internal-requests"><InternalRequestsPage user={user} /></GuardedRoute>} />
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
        <Route path="/invoice-readiness/:id" element={<GuardedRoute user={user} path="/invoice-readiness"><InvoiceReadinessPage /></GuardedRoute>} />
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
