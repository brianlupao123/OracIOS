import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { attendance, attendancePortal } from "../api/client.js";
import {
  acceptAttendanceScanPayload, attendanceModeFor, createAttemptTracker, describeAttendanceError, describeStatus, isValidPin, normalizeBadgeToken,
  performClockAction, sanitizePinInput, scannerSupport
} from "../attendanceModel.js";
import { startBadgeScan, scanFailureMessage } from "../attendanceScanner.js";
import { formatDateTime } from "../lib/format.js";
import { ICONS } from "../components/icons.jsx";
import AttendanceHistoryPanel from "../components/AttendanceHistoryPanel.jsx";
import AttendancePinPanel from "../components/AttendancePinPanel.jsx";
import TimesheetFormModal, { hasAttendanceTimesheetDraft } from "../components/TimesheetFormModal.jsx";
import PageHeaderBanner from "../components/PageHeaderBanner.jsx";
import { PageLoadingSkeleton, RestrictedState } from "../components/PageStates.jsx";
import Button from "../components/ui/Button.jsx";
import Field from "../components/ui/Field.jsx";
import Input from "../components/ui/Input.jsx";
import Notice from "../components/ui/Notice.jsx";
import Panel from "../components/ui/Panel.jsx";
import SectionTitle from "../components/ui/SectionTitle.jsx";
import Select from "../components/ui/Select.jsx";

// Attendance clock actions (Part 4). Technician: own badge + PIN on their own signed-in phone. Supervisor: shared
// kiosk, where the technician's badge and PIN are still required and the Supervisor is recorded as the person who
// entered it. Badge, PIN and scan data live only in this component's memory: never in browser storage, the URL, the
// console or any offline queue. This is a div group, not a <form>, so a stray submit can never put fields in the URL.
// Evidence only: nothing here shows or computes hours.

const COPY = {
  own: { title: "My attendance", subtitle: "Clock in and out with your Staff ID Card or badge and your PIN." },
  kiosk: { title: "Shared kiosk", subtitle: "Clock a technician in or out using their Staff ID Card or badge and their PIN." }
};

export default function AttendancePage({ user }) {
  const mode = attendanceModeFor(user?.role);
  const [status, setStatus] = useState({ phase: "loading" });
  const [badge, setBadge] = useState("");
  const [pin, setPin] = useState("");
  const [dispatchCardId, setDispatchCardId] = useState("");
  const [dispatches, setDispatches] = useState([]);
  const [selfOpenDispatchId, setSelfOpenDispatchId] = useState("");
  const [historyTick, setHistoryTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const [result, setResult] = useState(null);
  const [openTimesheetContext, setOpenTimesheetContext] = useState(null);
  const [timesheetNotice, setTimesheetNotice] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scanMessage, setScanMessage] = useState("");
  const [online, setOnline] = useState(() => (typeof navigator !== "undefined" && typeof navigator.onLine === "boolean" ? navigator.onLine : true));
  const tracker = useMemo(() => createAttemptTracker(), []);
  const support = useMemo(() => scannerSupport(), []);
  const videoRef = useRef(null);
  const stopScanRef = useRef(null);

  const loadStatus = useCallback(async () => {
    setStatus({ phase: "loading" });
    try {
      const described = describeStatus(await attendance.status());
      if (!described.enabled) {
        setStatus({ phase: "disabled", message: described.message });
        return;
      }
      setStatus({ phase: "ready", pinLength: described.pinLength });
      const scope = await attendancePortal.dispatches().catch(() => ({ dispatches: [] }));
      const list = Array.isArray(scope?.dispatches) ? scope.dispatches : [];
      setDispatches(list);
      const openId = scope?.self_clock_state?.open?.dispatch_card_id || "";
      setSelfOpenDispatchId(openId);
      setDispatchCardId((prev) => prev || openId || (list.length === 1 ? list[0].id : ""));
    } catch (error) {
      const info = describeAttendanceError(error);
      setStatus(info.kind === "disabled" ? { phase: "disabled", message: info.message } : { phase: "error", message: info.message });
    }
  }, []);

  useEffect(() => { if (mode) loadStatus(); }, [mode, loadStatus]);

  useEffect(() => {
    const on = () => setOnline(true); const off = () => setOnline(false);
    window.addEventListener("online", on); window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);

  const stopScan = useCallback(() => {
    if (stopScanRef.current) { stopScanRef.current(); stopScanRef.current = null; }
    setScanning(false);
  }, []);

  useEffect(() => {
    if (!scanning) return undefined;
    let cancelled = false;
    startBadgeScan({
      video: videoRef.current,
      acceptPayload: acceptAttendanceScanPayload,
      onToken: (token) => { stopScanRef.current = null; setBadge(token); setScanning(false); setScanMessage("Code scanned."); },
      onUnreadable: () => setScanMessage("Scan an ORAC Staff ID Card or attendance badge.")
    }).then((stop) => { if (cancelled) stop(); else stopScanRef.current = stop; })
      .catch((error) => { if (!cancelled) { setScanMessage(scanFailureMessage(error)); setScanning(false); } });
    const onHide = () => { if (document.hidden) stopScan(); };
    document.addEventListener("visibilitychange", onHide);
    return () => { cancelled = true; document.removeEventListener("visibilitychange", onHide); if (stopScanRef.current) { stopScanRef.current(); stopScanRef.current = null; } };
  }, [scanning, stopScan]);

  const pinLength = status.pinLength || 6;
  const badgeReady = Boolean(normalizeBadgeToken(badge));
  const pinReady = isValidPin(pin, pinLength);
  const canSubmit = status.phase === "ready" && badgeReady && pinReady && !busy && online;
  const canClockIn = canSubmit && Boolean(dispatchCardId);
  const timesheetContext = mode === "own" && result?.timesheetContext?.employeeId === user?.id
    ? result.timesheetContext : null;

  function resumableTimesheet(session) {
    const clockOutEventId = session.clock_out?.id;
    if (mode !== "own" || session.status !== "closed" || session.flags?.length ||
        !session.dispatch_card_id || !clockOutEventId) return null;
    if (!hasAttendanceTimesheetDraft(user.id, clockOutEventId)) return null;
    return {
      employeeId: user.id, dispatchCardId: session.dispatch_card_id, workDate: session.site_date,
      clockOutEventId, staffId: user.worker_ref || "", trade: user.trade || ""
    };
  }

  const resetAll = () => { stopScan(); setBadge(""); setPin(""); setNotice(null); setResult(null); setScanMessage(""); tracker.settle(); };

  const run = async (action) => {
    if (!canSubmit || (action === "clock_in" && !dispatchCardId)) return;
    stopScan(); setBusy(true); setNotice(null); setTimesheetNotice("");
    const outcome = await performClockAction({ api: attendance, action, badgeToken: badge, pin, dispatchCardId, tracker, pinLength, operator: { name: user?.name } });
    setBusy(false); setPin("");
    if (outcome.ok) { setBadge(""); setScanMessage(""); setResult(outcome.summary); setHistoryTick((t) => t + 1); if (mode === "own") setSelfOpenDispatchId(outcome.summary.state === "in" ? (dispatchCardId || selfOpenDispatchId) : ""); return; }
    if (outcome.info.kind === "disabled") { setStatus({ phase: "disabled", message: outcome.info.message }); return; }
    if (outcome.info.code === "ATTENDANCE_PIN_LOCKED" || outcome.info.code === "ATTENDANCE_PIN_NOT_SET") setBadge("");
    setNotice(outcome.info);
  };

  if (!mode) return <RestrictedState />;
  const copy = COPY[mode];

  return (
    <div className="space-y-5" data-attendance-mode={mode}>
      <PageHeaderBanner eyebrow="Field Work" title={copy.title} subtitle={copy.subtitle} iconPath={ICONS.clock} />

      {mode === "kiosk" && (
        <Notice variant="info" data-evidence="attendance-kiosk-attribution">
          Signed in as {user?.name || "Supervisor"}. Every action here is recorded as entered by you, on the technician’s behalf. Use the technician’s Staff ID Card or badge and their own PIN each time.
        </Notice>
      )}

      {status.phase === "loading" && <PageLoadingSkeleton rows={2} label="Checking attendance" />}

      {status.phase === "error" && (
        <div className="space-y-3">
          <Notice variant="error">{status.message}</Notice>
          <Button variant="secondary" onClick={loadStatus}>Try again</Button>
        </div>
      )}

      {status.phase === "disabled" && <Notice variant="info" data-evidence="attendance-disabled">{status.message}</Notice>}

      {status.phase === "ready" && (
        <div className="space-y-5">
          {dispatches.length === 0 && (
            <Notice variant="warning">
              No active dispatches are currently assigned to your account. Operations must roster you onto an active dispatch before you can clock in.
            </Notice>
          )}
          {mode === "own" && selfOpenDispatchId && (
            <Notice variant="info">
              You currently have an open attendance shift on dispatch {dispatches.find((d) => d.id === selfOpenDispatchId)?.dispatch_number || selfOpenDispatchId}.
            </Notice>
          )}
          <div className="grid gap-5 lg:grid-cols-2">
            <Panel header={<SectionTitle>{mode === "kiosk" ? "Technician card or badge" : "Your card or badge"}</SectionTitle>}>
              <div role="group" aria-label="Clock action" className="space-y-4">
                {!online && <Notice variant="warning">You are offline. Clock actions need a connection and are never saved for later.</Notice>}

                <Field id="attendance-dispatch" label="Active assigned dispatch" required hint="Only active dispatches assigned to you are shown.">
                  <Select id="attendance-dispatch" value={dispatchCardId} onChange={(event) => setDispatchCardId(event.target.value)} disabled={busy || dispatches.length === 0}>
                    <option value="">Select an active dispatch</option>
                    {dispatches.map((d) => (
                      <option key={d.id} value={d.id}>{d.dispatch_number || d.id}</option>
                    ))}
                  </Select>
                </Field>

                {/* RATE-1: read-only. Never used to calculate or prefill hours here. */}
                {dispatchCardId && (() => {
                  const selected = dispatches.find((d) => d.id === dispatchCardId);
                  const window = selected?.schedule_window;
                  return window
                    ? <p className="text-ux-caption text-orac-text-secondary" data-evidence="attendance-schedule-window">
                        Scheduled shift: {window.start_time}{"–"}{window.end_time}{window.crosses_midnight ? " (next day)" : ""}
                      </p>
                    : <p className="text-ux-caption text-orac-text-secondary" data-evidence="attendance-schedule-window-missing">
                        No schedule window set for this dispatch.
                      </p>;
                })()}

                <Field id="attendance-badge" label="Card or badge code" required hint={badgeReady ? "Code captured. It is cleared after each action." : "Scan the QR on your Staff ID Card or attendance badge, or type its code."}>
                  <Input id="attendance-badge" type="password" autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false}
                    value={badge} onChange={(event) => setBadge(event.target.value)} disabled={busy} />
                </Field>

                {support.supported ? (
                  <div className="space-y-2">
                    {scanning ? (
                      <>
                        <video ref={videoRef} muted playsInline className="aspect-video w-full rounded-lg border border-orac-border-default bg-orac-canvas object-cover" aria-label="Camera preview for scanning a Staff ID Card or badge" />
                        <Button variant="secondary" onClick={stopScan}>Stop scanning</Button>
                      </>
                    ) : (
                      <Button variant="secondary" onClick={() => { setScanMessage(""); setScanning(true); }} disabled={busy}>Scan card or badge</Button>
                    )}
                  </div>
                ) : (
                  <Notice variant="info" data-evidence="attendance-no-scanner">This browser cannot scan QR codes. Type the card or badge code instead.</Notice>
                )}
                {scanMessage && <p className="text-ux-secondary text-orac-text-secondary" role="status">{scanMessage}</p>}

                <Field id="attendance-pin" label={`${pinLength}-digit PIN`} required hint={mode === "kiosk" ? "The technician types their own PIN." : undefined}>
                  <Input id="attendance-pin" type="password" inputMode="numeric" pattern="[0-9]*" autoComplete="off" maxLength={pinLength}
                    value={pin} onChange={(event) => setPin(sanitizePinInput(event.target.value, pinLength))} disabled={busy} />
                </Field>

                {notice && <Notice variant={notice.kind === "network" ? "warning" : "error"} data-evidence="attendance-error">{notice.message}</Notice>}

                <div className="flex flex-col gap-3 sm:flex-row">
                  <Button variant="primary" className="w-full sm:w-auto" loading={busy} disabled={!canClockIn} onClick={() => run("clock_in")}>Clock in</Button>
                  <Button variant="secondary" className="w-full sm:w-auto" loading={busy} disabled={!canSubmit} onClick={() => run("clock_out")}>Clock out</Button>
                </div>
              </div>
            </Panel>

            <Panel header={<SectionTitle>Current state</SectionTitle>}>
              <div aria-live="polite" className="space-y-3" data-evidence="attendance-state">
                {result ? (
                  <>
                    <p className="text-ux-section font-semibold text-orac-text-primary">{result.stateLabel}</p>
                    <p className="text-ux-body text-orac-text-secondary">
                      {result.replayed ? "This action was already saved; nothing new was recorded. " : ""}
                      {result.eventLabel} recorded{result.technicianName ? ` for ${result.technicianName}` : ""} at {formatDateTime(result.serverTime)}.
                    </p>
                    {result.state === "in" && result.openSince && <p className="text-ux-body text-orac-text-secondary">Clocked in since {formatDateTime(result.openSince)}.</p>}
                    {mode === "kiosk" && <p className="text-ux-body text-orac-text-secondary">Entered by {result.recordedBy || user?.name || "you"} on the shared kiosk.</p>}
                    {result.evidenceOnly && <p className="text-ux-secondary text-orac-text-muted">Attendance evidence only. It does not compute hours, pay or billing.</p>}
                    {timesheetContext && (
                      <Button variant="secondary" onClick={() => setOpenTimesheetContext(timesheetContext)}>Start Timesheet</Button>
                    )}
                    {mode === "kiosk" && <Button variant="secondary" onClick={resetAll}>Next technician</Button>}
                  </>
                ) : (
                  <p className="text-ux-body text-orac-text-secondary">
                    The current state is shown after you clock in or out. Nothing has been recorded in this visit yet.
                  </p>
                )}
              </div>
            </Panel>
          </div>

          {mode === "own" && <AttendancePinPanel pinLength={pinLength} />}

          {timesheetNotice && (
            <Notice variant="info">{timesheetNotice} <Link className="underline" to="/worksheets">Open Timesheets</Link></Notice>
          )}
          {openTimesheetContext?.employeeId === user.id && (
            <TimesheetFormModal
              isOpen
              user={user}
              dispatches={dispatches}
              attendanceContext={openTimesheetContext}
              onClose={() => setOpenTimesheetContext(null)}
              onSaved={(message) => {
                setTimesheetNotice(message);
                setResult((current) => current?.timesheetContext?.clockOutEventId === openTimesheetContext.clockOutEventId
                  ? { ...current, timesheetContext: null } : current);
              }}
            />
          )}

          <AttendanceHistoryPanel mode={mode} dispatchFilter={dispatchCardId} refreshKey={historyTick}
            resumableTimesheet={resumableTimesheet} onResumeTimesheet={setOpenTimesheetContext} />
        </div>
      )}
    </div>
  );
}
