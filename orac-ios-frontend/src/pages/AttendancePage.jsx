import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { attendance, attendancePortal } from "../api/client.js";
import {
  acceptAttendanceScanPayload, attendanceModeFor, createAttemptTracker, describeAttendanceError, describeStatus, describeTimesheetDraft, isValidPin,
  normalizeBadgeToken, normalizeTypedStaffId, performClockAction, performWorkerCheck, sanitizePinInput, scannerSupport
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
//
// Mine-site kiosk (Brian, 14 Dec 2026): the Supervisor picks the Job Card, scans the card QR or, if it will not scan,
// types the printed Staff ID, checks the worker's photo and induction ("Check worker", read-only, no PIN), and the
// Technician types their own PIN. A kiosk clock-in starts the day's draft Timesheet on the server and a clock-out
// completes its time window; hours are still entered and reviewed in Timesheets.

const COPY = {
  own: { title: "My attendance", subtitle: "Clock in and out with your Staff ID Card or badge and your PIN." },
  kiosk: { title: "Shared kiosk", subtitle: "Clock a technician in or out with their Staff ID Card (or the printed Staff ID) and their PIN." }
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
  const [entryMethod, setEntryMethod] = useState("card"); // kiosk only: "card" (QR / code) or "staff_id" (typed)
  const [typedStaffId, setTypedStaffId] = useState("");
  const [workerCheck, setWorkerCheck] = useState(null);
  const [checking, setChecking] = useState(false);
  const [checkRequest, setCheckRequest] = useState(0);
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
      onToken: (token) => { stopScanRef.current = null; setBadge(token); setScanning(false); setScanMessage("Code scanned."); if (mode === "kiosk") setCheckRequest((n) => n + 1); },
      onUnreadable: () => setScanMessage("Scan an ORAC Staff ID Card or attendance badge."),
      onError: (error) => { setScanMessage(scanFailureMessage(error)); stopScan(); }
    }).then((stop) => { if (cancelled) stop(); else stopScanRef.current = stop; })
      .catch((error) => { if (!cancelled) { setScanMessage(scanFailureMessage(error)); setScanning(false); } });
    const onHide = () => { if (document.hidden) stopScan(); };
    document.addEventListener("visibilitychange", onHide);
    return () => { cancelled = true; document.removeEventListener("visibilitychange", onHide); if (stopScanRef.current) { stopScanRef.current(); stopScanRef.current = null; } };
  }, [scanning, stopScan, mode]);

  const pinLength = status.pinLength || 6;
  const badgeReady = Boolean(normalizeBadgeToken(badge));
  const typing = mode === "kiosk" && entryMethod === "staff_id";
  const typedId = typing ? normalizeTypedStaffId(typedStaffId) : "";
  const credentialReady = typing ? Boolean(typedId) : badgeReady;
  // The worker check belongs to one credential on one Job Card; changing either asks for a new check.
  const credentialKey = `${typing ? `staff-id:${typedId}` : normalizeBadgeToken(badge)}|${dispatchCardId}`;
  const checkedWorker = mode === "kiosk" && workerCheck?.key === credentialKey ? workerCheck.worker : null;
  const pinReady = isValidPin(pin, pinLength);
  // Kiosk: the Job Card and a passed worker check are required for both clock-in and clock-out.
  const canSubmit = status.phase === "ready" && credentialReady && pinReady && !busy && online
    && (mode !== "kiosk" || (Boolean(dispatchCardId) && Boolean(checkedWorker)));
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

  const clearWorker = () => { setBadge(""); setTypedStaffId(""); setWorkerCheck(null); };
  const resetAll = () => { stopScan(); clearWorker(); setPin(""); setNotice(null); setResult(null); setScanMessage(""); tracker.settle(); };
  const chooseEntry = (method) => { stopScan(); setEntryMethod(method); clearWorker(); setPin(""); setNotice(null); setScanMessage(""); };

  const runCheck = useCallback(async () => {
    if (mode !== "kiosk" || !credentialReady || !dispatchCardId || checking || !online) return;
    const key = credentialKey;
    setChecking(true); setNotice(null);
    const outcome = await performWorkerCheck({ api: attendance, badgeToken: typing ? "" : badge, staffId: typing ? typedStaffId : "", dispatchCardId });
    setChecking(false);
    setWorkerCheck(outcome.ok ? { key, worker: outcome.worker } : null);
    if (!outcome.ok) setNotice(outcome.info);
  }, [mode, credentialReady, dispatchCardId, checking, online, credentialKey, typing, badge, typedStaffId]);

  useEffect(() => { if (checkRequest) runCheck(); }, [checkRequest]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (action) => {
    if (!canSubmit || (action === "clock_in" && !dispatchCardId)) return;
    stopScan(); setBusy(true); setNotice(null); setTimesheetNotice("");
    const outcome = await performClockAction({ api: attendance, action, badgeToken: typing ? "" : badge, staffId: typing ? typedStaffId : "", pin, dispatchCardId, tracker, pinLength, operator: { name: user?.name } });
    setBusy(false); setPin("");
    if (outcome.ok) { setBadge(""); setTypedStaffId(""); setWorkerCheck(null); setScanMessage(""); setResult(outcome.summary); setHistoryTick((t) => t + 1); if (mode === "own") setSelfOpenDispatchId(outcome.summary.state === "in" ? (dispatchCardId || selfOpenDispatchId) : ""); return; }
    if (outcome.info.kind === "disabled") { setStatus({ phase: "disabled", message: outcome.info.message }); return; }
    if (outcome.info.code === "ATTENDANCE_PIN_LOCKED" || outcome.info.code === "ATTENDANCE_PIN_NOT_SET") clearWorker();
    setNotice(outcome.info);
  };

  if (!mode) return <RestrictedState />;
  const copy = COPY[mode];

  return (
    <div className="space-y-5" data-attendance-mode={mode}>
      <PageHeaderBanner eyebrow="Field Work" title={copy.title} subtitle={copy.subtitle} iconPath={ICONS.clock} />

      {mode === "kiosk" && (
        <Notice variant="info" data-evidence="attendance-kiosk-attribution">
          Signed in as {user?.name || "Supervisor"}. Every action here is recorded as entered by you, on the technician’s behalf. Choose the Job Card, scan the technician’s Staff ID Card (or type the printed Staff ID if the QR will not scan), check their photo, then they type their own PIN.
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
              No active Job Cards are assigned to you. Ask Operations to add you to a Job Card before you clock in.
            </Notice>
          )}
          {mode === "own" && selfOpenDispatchId && (
            <Notice variant="info">
              You are still clocked in on Job Card {dispatches.find((d) => d.id === selfOpenDispatchId)?.dispatch_number || selfOpenDispatchId}.
            </Notice>
          )}
          <div className="grid gap-5 lg:grid-cols-2">
            <Panel header={<SectionTitle>{mode === "kiosk" ? "Technician card or badge" : "Your card or badge"}</SectionTitle>}>
              <div role="group" aria-label="Clock action" className="space-y-4">
                {!online && <Notice variant="warning">You are offline. Clock actions need a connection and are never saved for later.</Notice>}

                <Field id="attendance-dispatch" label="Assigned Job Card" required hint="Only your active Job Cards appear here.">
                  <Select id="attendance-dispatch" value={dispatchCardId} onChange={(event) => setDispatchCardId(event.target.value)} disabled={busy || dispatches.length === 0}>
                    <option value="">Select a Job Card</option>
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
                        No schedule is set for this Job Card.
                      </p>;
                })()}

                {mode === "kiosk" && (
                  <div role="group" aria-label="How to identify the technician" className="flex flex-col gap-2 sm:flex-row" data-evidence="attendance-entry-method">
                    <Button variant={typing ? "secondary" : "primary"} aria-pressed={!typing} className="w-full sm:w-auto" onClick={() => chooseEntry("card")} disabled={busy}>Card or badge</Button>
                    <Button variant={typing ? "primary" : "secondary"} aria-pressed={typing} className="w-full sm:w-auto" onClick={() => chooseEntry("staff_id")} disabled={busy}>Type printed Staff ID</Button>
                  </div>
                )}

                {typing && (
                  <Field id="attendance-staff-id" label="Printed Staff ID" required hint="Type the number printed on the card, for example 260001. Use this only when the QR will not scan.">
                    <Input id="attendance-staff-id" type="text" autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} maxLength={20}
                      value={typedStaffId} onChange={(event) => setTypedStaffId(event.target.value)} disabled={busy} />
                  </Field>
                )}

                {!typing && (<>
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
                      <Button variant="secondary" onClick={() => { setScanMessage(""); setScanning(true); }} disabled={busy}>Open camera scanner</Button>
                    )}
                  </div>
                ) : (
                  <Notice variant="info" data-evidence="attendance-no-scanner">Camera scanning is unavailable here. {mode === "kiosk" ? "Use Type printed Staff ID above." : "Enter the card or badge code."}</Notice>
                )}
                {scanMessage && <p className="text-ux-secondary text-orac-text-secondary" role="status">{scanMessage}</p>}
                </>)}

                {mode === "kiosk" && (
                  <div className="space-y-3">
                    <Button variant="secondary" className="w-full sm:w-auto" loading={checking}
                      disabled={!credentialReady || !dispatchCardId || checking || busy || !online} onClick={runCheck}>Check worker</Button>
                    {checkedWorker
                      ? <WorkerCheckCard worker={checkedWorker} />
                      : credentialReady && dispatchCardId && !checking && (
                        <p className="text-ux-caption text-orac-text-secondary" data-evidence="attendance-check-needed">Check the worker before clocking them in or out.</p>
                      )}
                  </div>
                )}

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
                    {result.inductionException && (
                      <Notice variant="warning" data-evidence="attendance-induction-exception">{result.inductionException}</Notice>
                    )}
                    {result.timesheetDraft && (
                      <Notice variant={result.timesheetDraft.outcome === "locked" ? "warning" : "info"} data-evidence="attendance-timesheet-draft">
                        {describeTimesheetDraft(result.timesheetDraft)} <Link className="underline" to="/worksheets">Open Timesheets</Link>
                      </Notice>
                    )}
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

// What the Supervisor sees at the gate: photo, name, trade, Staff ID, Job Card and induction. Nothing else (no
// contact details, National ID, payroll number, bank details or pay) is sent by the server or shown here.
function WorkerCheckCard({ worker }) {
  // An induction EXCEPTION is advisory: the clock action is still allowed and the exception goes on the Timesheet.
  const tone = worker.induction.status === "PASSED" ? "success" : worker.induction.status === "EXCEPTION" ? "warning" : "info";
  return (
    <div className="space-y-3 rounded-lg border border-orac-border-default p-3" data-evidence="attendance-worker-check">
      <div className="flex items-center gap-3">
        {worker.photo
          ? <img src={worker.photo} alt={`Photo on ${worker.name}'s Staff ID card`} className="h-20 w-16 flex-none rounded-md border border-orac-border-default object-cover" />
          : <div className="flex h-20 w-16 flex-none items-center justify-center rounded-md border border-dashed border-orac-border-default text-ux-caption text-orac-text-muted">No photo</div>}
        <div className="min-w-0">
          <p className="text-ux-section font-semibold text-orac-text-primary">{worker.name}</p>
          <p className="text-ux-body text-orac-text-secondary">{[worker.trade, worker.staffId && `Staff ID ${worker.staffId}`].filter(Boolean).join(" · ")}</p>
          <p className="text-ux-caption text-orac-text-secondary">Job Card {worker.jobNumber}{worker.site ? ` · ${worker.site}` : ""}</p>
          <p className="text-ux-caption text-orac-text-secondary">{worker.clockedIn ? "Currently clocked in" : "Currently clocked out"}</p>
        </div>
      </div>
      <Notice variant={tone} data-evidence="attendance-worker-induction">{worker.induction.message || worker.induction.status}</Notice>
      <p className="text-ux-caption text-orac-text-muted">Compare the photo with the person in front of you before they type their PIN.</p>
    </div>
  );
}
