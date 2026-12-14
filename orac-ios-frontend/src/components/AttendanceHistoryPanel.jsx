import React, { useCallback, useEffect, useState } from "react";
import { attendancePortal } from "../api/client.js";
import { formatDateTime } from "../lib/format.js";
import Badge from "./ui/Badge.jsx";
import Button from "./ui/Button.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";
import Modal from "./Modal.jsx";
import Notice from "./ui/Notice.jsx";
import Panel from "./ui/Panel.jsx";
import SectionTitle from "./ui/SectionTitle.jsx";
import Select from "./ui/Select.jsx";

const FLAG_LABELS = {
  next_clock_in_without_clock_out: "Previous shift unclosed",
  open_longer_than_max_shift: "Open shift overdue",
  clock_out_without_clock_in: "Orphan clock-out",
  clock_out_on_different_dispatch: "Clocked out on a different Job Card",
  longer_than_max_shift: "Shift exceeded max open window"
};

export default function AttendanceHistoryPanel({ mode, dispatchFilter = "", refreshKey = 0, resumableTimesheet, onResumeTimesheet }) {
  const [history, setHistory] = useState({ phase: "loading", events: [], sessions: [] });
  const [reviewModal, setReviewModal] = useState(null);
  const [reviewStatus, setReviewStatus] = useState("acknowledged");
  const [reviewNote, setReviewNote] = useState("");
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState("");

  const loadHistory = useCallback(async () => {
    try {
      const data = await attendancePortal.events(dispatchFilter ? { dispatch_card_id: dispatchFilter } : {});
      setHistory({
        phase: "ready",
        events: Array.isArray(data?.events) ? data.events : [],
        sessions: Array.isArray(data?.sessions) ? data.sessions : []
      });
    } catch {
      setHistory((prev) => ({ ...prev, phase: "error" }));
    }
  }, [dispatchFilter]);

  useEffect(() => { loadHistory(); }, [loadHistory, refreshKey]);

  const submitReview = async () => {
    if (!reviewModal?.id || reviewNote.trim().length < 3) {
      setReviewError("Enter a short review note (at least 3 characters).");
      return;
    }
    setReviewBusy(true);
    setReviewError("");
    try {
      await attendancePortal.reviewEvent(reviewModal.id, { status: reviewStatus, note: reviewNote.trim() });
      setReviewModal(null);
      setReviewNote("");
      await loadHistory();
    } catch (error) {
      setReviewError(error?.message || "Could not record the review note.");
    } finally {
      setReviewBusy(false);
    }
  };

  const title = mode === "kiosk" ? "Attendance and exceptions by Job Card" : "My attendance history";

  return (
    <Panel header={<SectionTitle>{title}</SectionTitle>}>
      <div className="space-y-4">
        <p className="text-ux-body text-orac-text-secondary">
          Evidence log of server-recorded badge scans. Confirm worked hours manually on a Timesheet before approval.
        </p>

        {history.phase === "error" && (
          <Notice variant="error">Attendance history could not be loaded right now.</Notice>
        )}

        {history.phase === "ready" && history.sessions.length === 0 && history.events.length === 0 && (
          <p className="text-ux-body text-orac-text-muted">No attendance scans have been recorded in this scope yet.</p>
        )}

        {history.phase === "ready" && history.sessions.length > 0 && (
          <div className="space-y-3">
            <h3 className="text-ux-body font-semibold text-orac-text-primary">Shift sessions</h3>
            <div className="space-y-2">
              {history.sessions.map((s, idx) => {
                const draft = mode === "own" ? resumableTimesheet?.(s) : null;
                return (
                <div key={`${s.clock_in?.id || s.clock_out?.id || idx}`} className="rounded-lg border border-orac-border-default bg-orac-canvas p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {mode === "kiosk" && s.technician_name && (
                        <span className="font-semibold text-orac-text-primary">{s.technician_name}</span>
                      )}
                      <span className="text-ux-secondary text-orac-text-secondary">
                        {s.dispatch_number || s.dispatch_card_id || "No Job Card"} · {s.site_date}
                      </span>
                    </div>
                    <Badge tone={s.is_anomaly ? "warning" : s.status === "closed" ? "success" : "info"}>
                      {s.status.replaceAll("_", " ")}
                    </Badge>
                  </div>

                  <div className="text-ux-secondary text-orac-text-secondary">
                    {s.clock_in ? `In: ${formatDateTime(s.clock_in.at)}` : "In: Missing"} · {s.clock_out ? `Out: ${formatDateTime(s.clock_out.at)}` : "Out: Not closed"}
                  </div>

                  {Array.isArray(s.flags) && s.flags.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {s.flags.map((flag) => (
                        <Badge key={flag} tone="warning">{FLAG_LABELS[flag] || flag}</Badge>
                      ))}
                    </div>
                  )}

                  {Array.isArray(s.reviews) && s.reviews.length > 0 && (
                    <div className="rounded border border-orac-border-default bg-orac-surface-muted p-2 text-ux-secondary text-orac-text-secondary">
                      {s.reviews.map((rev) => (
                        <div key={rev.id}>
                          Supervisor review ({rev.status}): {rev.note} — {rev.reviewed_by_name || "Supervisor"}
                        </div>
                      ))}
                    </div>
                  )}

                  {draft && (
                    <Button variant="secondary" onClick={() => onResumeTimesheet(draft)}>Resume Timesheet draft</Button>
                  )}
                  {mode === "kiosk" && (s.clock_in?.id || s.clock_out?.id) && (
                    <div>
                      <Button
                        variant="secondary"
                        onClick={() => {
                          setReviewModal({ id: s.clock_in?.id || s.clock_out?.id, label: `${s.technician_name || "Technician"} (${s.site_date})` });
                          setReviewStatus("acknowledged");
                          setReviewNote("");
                          setReviewError("");
                        }}
                      >
                        Record review note
                      </Button>
                    </div>
                  )}
                </div>
                );
              })}
            </div>
          </div>
        )}

        {history.phase === "ready" && history.events.length > 0 && (
          <div className="space-y-2 border-t border-orac-border-default pt-3">
            <h3 className="text-ux-body font-semibold text-orac-text-primary">Raw immutable scan log</h3>
            <ul className="space-y-1 text-ux-secondary text-orac-text-secondary">
              {history.events.slice(0, 15).map((ev) => (
                <li key={ev.id} className="flex flex-wrap justify-between gap-2 border-b border-orac-border-default py-1.5">
                  <span>
                    #{ev.seq} · {ev.event_type === "clock_in" ? "Clock-in" : "Clock-out"}
                    {mode === "kiosk" && ev.technician_name ? ` · ${ev.technician_name}` : ""}
                    {ev.dispatch_number ? ` · ${ev.dispatch_number}` : ""}
                    {ev.capture_channel === "shared_kiosk" && ev.recorded_by_name ? ` (kiosk: ${ev.recorded_by_name})` : " (self-phone)"}
                  </span>
                  <span>{formatDateTime(ev.server_time)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <Modal title="Record Supervisor attendance review" isOpen={Boolean(reviewModal)} onClose={() => setReviewModal(null)}>
        <div role="group" aria-label="Supervisor attendance review" className="space-y-4">
          <p className="text-ux-body text-orac-text-secondary">
            Recording a note for <strong>{reviewModal?.label}</strong> appends an independent review record without altering the raw attendance chain.
          </p>
          {reviewError && <Notice variant="error">{reviewError}</Notice>}
          <Field id="att-review-status" label="Review outcome">
            <Select id="att-review-status" value={reviewStatus} onChange={(e) => setReviewStatus(e.target.value)} disabled={reviewBusy}>
              <option value="acknowledged">Acknowledged</option>
              <option value="exception_noted">Exception noted</option>
              <option value="resolved">Anomaly resolved</option>
            </Select>
          </Field>
          <Field id="att-review-note" label="Supervisor note" required>
            <Input id="att-review-note" value={reviewNote} onChange={(e) => setReviewNote(e.target.value)} placeholder="Explain shift verification or anomaly resolution" disabled={reviewBusy} />
          </Field>
          <div className="flex justify-end gap-3">
            <Button variant="secondary" disabled={reviewBusy} onClick={() => setReviewModal(null)}>Cancel</Button>
            <Button variant="primary" loading={reviewBusy} onClick={submitReview}>Save review note</Button>
          </div>
        </div>
      </Modal>
    </Panel>
  );
}
