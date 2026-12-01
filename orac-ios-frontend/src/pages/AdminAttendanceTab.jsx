import React, { useCallback, useEffect, useState } from "react";
import { attendance, attendancePortal } from "../api/client.js";
import { formatDateTime } from "../lib/format.js";
import Badge from "../components/ui/Badge.jsx";
import Button from "../components/ui/Button.jsx";
import Field from "../components/ui/Field.jsx";
import Input from "../components/ui/Input.jsx";
import Modal from "../components/Modal.jsx";
import Notice from "../components/ui/Notice.jsx";
import Panel from "../components/ui/Panel.jsx";
import SectionTitle from "../components/ui/SectionTitle.jsx";
import Select from "../components/ui/Select.jsx";

export default function AdminAttendanceTab({ user }) {
  const allowed = user?.role === "Admin" || user?.role === "Operations";
  const [status, setStatus] = useState({ phase: "loading", message: "" });
  const [technicians, setTechnicians] = useState([]);
  const [badges, setBadges] = useState([]);
  const [history, setHistory] = useState({ events: [], chain: null });
  const [selectedTechId, setSelectedTechId] = useState("");
  const [validDays, setValidDays] = useState("180");
  const [issuedBadge, setIssuedBadge] = useState(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [banner, setBanner] = useState(null);

  const [withdrawModal, setWithdrawModal] = useState(null);
  const [withdrawReason, setWithdrawReason] = useState("");
  const [clearPinModal, setClearPinModal] = useState(null);
  const [clearReason, setClearReason] = useState("");

  const loadAll = useCallback(async () => {
    if (!allowed) return;
    setStatus({ phase: "loading", message: "" });
    try {
      const s = await attendance.status();
      if (s?.enabled !== true) {
        setStatus({ phase: "disabled", message: "Attendance is not enabled yet." });
        return;
      }
      setStatus({ phase: "ready", pinLength: s.pin_length || 6 });
      const [techs, badgeRows, histData] = await Promise.all([
        attendancePortal.technicians(),
        attendancePortal.listBadges(),
        attendancePortal.events()
      ]);
      setTechnicians(Array.isArray(techs) ? techs : []);
      setBadges(Array.isArray(badgeRows) ? badgeRows : []);
      setHistory({
        events: Array.isArray(histData?.events) ? histData.events : [],
        chain: histData?.chain || null
      });
    } catch (err) {
      if (err?.code === "FEATURE_DISABLED") {
        setStatus({ phase: "disabled", message: "Attendance is not enabled yet." });
      } else {
        setStatus({ phase: "error", message: err?.message || "Could not load attendance management." });
      }
    }
  }, [allowed]);

  useEffect(() => { loadAll(); }, [loadAll]);

  const handleIssueBadge = async () => {
    if (!selectedTechId) {
      setBanner({ variant: "error", text: "Choose an active Technician account first." });
      return;
    }
    const daysNum = Number(validDays);
    if (!Number.isInteger(daysNum) || daysNum < 1 || daysNum > 365) {
      setBanner({ variant: "error", text: "Validity period must be a whole number from 1 to 365 days." });
      return;
    }
    setActionBusy(true);
    setBanner(null);
    try {
      const data = await attendancePortal.issueBadge({ technician_id: selectedTechId, valid_days: daysNum });
      setIssuedBadge(data);
      setBanner({ variant: "success", text: `Badge issued for ${data?.badge?.technician_name || "Technician"}. Print or hand over now; it is shown only once.` });
      await loadAll();
    } catch (err) {
      setBanner({ variant: "error", text: err?.message || "Could not issue badge." });
    } finally {
      setActionBusy(false);
    }
  };

  const confirmWithdraw = async () => {
    if (!withdrawModal?.id || withdrawReason.trim().length < 3) {
      setBanner({ variant: "error", text: "Enter a withdrawal reason (at least 3 characters)." });
      return;
    }
    setActionBusy(true);
    setBanner(null);
    try {
      await attendancePortal.withdrawBadge(withdrawModal.id, withdrawReason.trim());
      setWithdrawModal(null);
      setWithdrawReason("");
      setBanner({ variant: "success", text: "Badge withdrawn immediately." });
      await loadAll();
    } catch (err) {
      setBanner({ variant: "error", text: err?.message || "Could not withdraw badge." });
    } finally {
      setActionBusy(false);
    }
  };

  const confirmClearPin = async () => {
    if (!clearPinModal?.id || clearReason.trim().length < 3) {
      setBanner({ variant: "error", text: "Enter a reason for clearing the PIN (at least 3 characters)." });
      return;
    }
    setActionBusy(true);
    setBanner(null);
    try {
      await attendancePortal.clearPin(clearPinModal.id, clearReason.trim());
      setClearPinModal(null);
      setClearReason("");
      setBanner({ variant: "success", text: "PIN cleared. The Technician can set a fresh private PIN next time they sign in." });
      await loadAll();
    } catch (err) {
      setBanner({ variant: "error", text: err?.message || "Could not clear PIN." });
    } finally {
      setActionBusy(false);
    }
  };

  if (!allowed) {
    return <Notice variant="error">Only Admin and Operations may manage attendance badges and PIN resets.</Notice>;
  }

  return (
    <div className="space-y-6">
      {status.phase === "loading" && <p className="text-ux-body text-orac-text-secondary">Checking attendance configuration...</p>}
      {status.phase === "disabled" && <Notice variant="info" data-evidence="admin-attendance-disabled">{status.message}</Notice>}
      {status.phase === "error" && <Notice variant="error">{status.message}</Notice>}

      {status.phase === "ready" && (
        <>
          {banner && <Notice variant={banner.variant}>{banner.text}</Notice>}

          <Panel header={<SectionTitle>Issue QR attendance badge (Admin &amp; Operations)</SectionTitle>}>
            <div className="space-y-4">
              <p className="text-ux-body text-orac-text-secondary">
                Select an active Technician account to issue a signed badge. Re-issuing automatically withdraws any previous active badge for that Technician. Badge tokens are never stored on the server, emailed, or attached to job cards.
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field id="badge-tech" label="Active Technician" required>
                  <Select id="badge-tech" value={selectedTechId} onChange={(e) => setSelectedTechId(e.target.value)} disabled={actionBusy}>
                    <option value="">Choose a Technician</option>
                    {technicians.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name || t.id}{t.trade ? ` (${t.trade})` : ""}{t.pin_locked ? " [PIN locked]" : !t.has_pin ? " [PIN not set]" : ""}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field id="badge-days" label="Validity (days, 1 to 365)" hint="Use 7-30 days for short-term/acting Technicians or 180 days standard.">
                  <Input id="badge-days" type="number" min={1} max={365} value={validDays} onChange={(e) => setValidDays(e.target.value)} disabled={actionBusy} />
                </Field>
              </div>
              <div className="flex flex-wrap gap-3">
                <Button variant="primary" loading={actionBusy} onClick={handleIssueBadge}>Issue one-time QR badge</Button>
                <Button variant="secondary" onClick={() => setValidDays("7")} disabled={actionBusy}>Temporary 7 days</Button>
                <Button variant="secondary" onClick={() => setValidDays("180")} disabled={actionBusy}>Standard 180 days</Button>
              </div>

              {issuedBadge?.qr_svg && (
                <div className="rounded-xl border border-orac-info-border bg-orac-info-bg p-5 space-y-4" data-evidence="issued-badge-once">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-ux-section font-semibold text-orac-text-primary">
                      One-time QR badge for {issuedBadge.badge?.technician_name || "Technician"}
                    </h3>
                    <Badge tone="warning">Shown once only</Badge>
                  </div>
                  <p className="text-ux-body text-orac-text-secondary">
                    Print or deliver this QR code directly. Closing or leaving this screen clears the badge secret permanently from memory.
                  </p>
                  <div className="flex flex-wrap items-center gap-6">
                    <img
                      src={`data:image/svg+xml;utf8,${encodeURIComponent(issuedBadge.qr_svg)}`}
                      alt={`QR badge for ${issuedBadge.badge?.technician_name || "Technician"}`}
                      className="h-44 w-44 rounded-lg border border-orac-border-default bg-orac-canvas p-2"
                    />
                    <div className="space-y-2 text-ux-body text-orac-text-primary">
                      <div>Badge ID: {issuedBadge.badge?.id}</div>
                      <div>Expires: {formatDateTime(issuedBadge.badge?.expires_at)}</div>
                      <div className="flex flex-wrap gap-3 pt-2">
                        <Button variant="primary" onClick={() => window.print()}>Print badge</Button>
                        <Button variant="secondary" onClick={() => setIssuedBadge(null)}>Hide and clear from screen</Button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </Panel>

          <Panel header={<SectionTitle>Technician PIN recovery</SectionTitle>}>
            <div className="space-y-3">
              <p className="text-ux-body text-orac-text-secondary">
                Technicians set their own 6-digit PINs privately. If a worker is locked out or forgets their PIN, clear it here so they can set a new one cleanly.
              </p>
              <div className="space-y-2">
                {technicians.map((t) => (
                  <div key={t.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-orac-border-default bg-orac-canvas p-3">
                    <div>
                      <span className="font-semibold text-orac-text-primary">{t.name || t.id}</span>
                      <span className="ml-2 text-ux-secondary text-orac-text-secondary">{t.trade || "Technician"}</span>
                      <div className="mt-1 flex flex-wrap gap-2">
                        <Badge tone={t.pin_locked ? "danger" : t.has_pin ? "success" : "warning"}>
                          {t.pin_locked ? "PIN locked" : t.has_pin ? "PIN set" : "No PIN set"}
                        </Badge>
                        <Badge tone={t.has_active_badge ? "info" : "neutral"}>
                          {t.has_active_badge ? "Active badge" : "No active badge"}
                        </Badge>
                      </div>
                    </div>
                    {t.has_pin && (
                      <Button variant="secondary" disabled={actionBusy} onClick={() => { setClearPinModal(t); setClearReason(""); }}>
                        Clear PIN
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </Panel>

          <Panel header={<SectionTitle>Badge metadata register</SectionTitle>}>
            {badges.length === 0 ? (
              <p className="text-ux-body text-orac-text-muted">No attendance badges have been issued yet.</p>
            ) : (
              <div className="space-y-2">
                {badges.map((b) => (
                  <div key={b.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-orac-border-default bg-orac-canvas p-3">
                    <div>
                      <div className="font-semibold text-orac-text-primary">{b.technician_name || b.technician_id} · {b.id}</div>
                      <div className="text-ux-secondary text-orac-text-secondary">
                        Issued {formatDateTime(b.issued_at)} · Expires {formatDateTime(b.expires_at)}
                        {b.withdrawn_reason ? ` · Withdrawn: ${b.withdrawn_reason}` : ""}
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <Badge tone={b.status === "active" ? "success" : "neutral"}>{b.status}</Badge>
                      {b.status === "active" && (
                        <Button variant="secondary" disabled={actionBusy} onClick={() => { setWithdrawModal(b); setWithdrawReason(""); }}>
                          Withdraw badge
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Panel>

          <Panel header={<SectionTitle>Attendance event audit &amp; hash chain</SectionTitle>}>
            <div className="space-y-3">
              {history.chain && (
                <Notice variant={history.chain.ok ? "success" : "error"}>
                  Event chain integrity: {history.chain.ok ? "Valid" : "Mismatch detected"} · {history.chain.count} event(s)
                  {history.chain.head ? ` · Head seq #${history.chain.head.seq}` : ""}
                </Notice>
              )}
              {history.events.length === 0 ? (
                <p className="text-ux-body text-orac-text-muted">No attendance events recorded yet.</p>
              ) : (
                <ul className="space-y-1 text-ux-secondary text-orac-text-secondary">
                  {history.events.slice(0, 20).map((ev) => (
                    <li key={ev.id} className="flex flex-wrap justify-between gap-2 border-b border-orac-border-default py-1.5">
                      <span>
                        #{ev.seq} · {ev.event_type === "clock_in" ? "Clock-in" : "Clock-out"} · {ev.technician_name || ev.technician_id} · {ev.dispatch_number || ev.dispatch_card_id || "No dispatch"} · {ev.capture_channel}
                      </span>
                      <span>{formatDateTime(ev.server_time)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Panel>
        </>
      )}

      <Modal title="Withdraw QR attendance badge" isOpen={Boolean(withdrawModal)} onClose={() => setWithdrawModal(null)}>
        <div role="group" aria-label="Withdraw badge" className="space-y-4">
          <p className="text-ux-body text-orac-text-secondary">
            Withdrawing badge <strong>{withdrawModal?.id}</strong> stops scans immediately on the next attempt.
          </p>
          <Field id="withdraw-reason" label="Withdrawal reason" required>
            <Input id="withdraw-reason" value={withdrawReason} onChange={(e) => setWithdrawReason(e.target.value)} placeholder="e.g. Lost on site, worker left project" />
          </Field>
          <div className="flex justify-end gap-3">
            <Button variant="secondary" onClick={() => setWithdrawModal(null)}>Cancel</Button>
            <Button variant="primary" loading={actionBusy} onClick={confirmWithdraw}>Withdraw immediately</Button>
          </div>
        </div>
      </Modal>

      <Modal title="Clear Technician attendance PIN" isOpen={Boolean(clearPinModal)} onClose={() => setClearPinModal(null)}>
        <div role="group" aria-label="Clear attendance PIN" className="space-y-4">
          <p className="text-ux-body text-orac-text-secondary">
            Clearing <strong>{clearPinModal?.name || clearPinModal?.id}</strong>’s PIN unlocks and removes the old PIN without choosing a default. They will set a new private PIN themselves.
          </p>
          <Field id="clear-pin-reason" label="Reason" required>
            <Input id="clear-pin-reason" value={clearReason} onChange={(e) => setClearReason(e.target.value)} placeholder="e.g. Locked after forgotten PIN" />
          </Field>
          <div className="flex justify-end gap-3">
            <Button variant="secondary" onClick={() => setClearPinModal(null)}>Cancel</Button>
            <Button variant="primary" loading={actionBusy} onClick={confirmClearPin}>Clear PIN</Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
