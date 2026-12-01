import React, { useState } from "react";
import { dispatch } from "../api/client.js";
import { validateScheduleWindowInput } from "../lib/dispatchScheduleWindowLogic.js";
import Button from "./ui/Button.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";

// RATE-1: additive, Operations-only local shift time window.
// Read-only for every other role. Never computes hours, overtime, pay, or
// billing -- this card only displays and (for Operations) edits the window
// itself. "No schedule window set" is shown explicitly; nothing is guessed.
export default function DispatchScheduleWindowCard({ dispatchId, scheduleWindow, canManage, onChanged }) {
  const [editing, setEditing] = useState(false);
  const [startTime, setStartTime] = useState(scheduleWindow?.start_time || "");
  const [endTime, setEndTime] = useState(scheduleWindow?.end_time || "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  function resetToCurrent() {
    setEditing(false);
    setError("");
    setStartTime(scheduleWindow?.start_time || "");
    setEndTime(scheduleWindow?.end_time || "");
  }

  async function save() {
    if (saving) return;
    setError("");
    const check = validateScheduleWindowInput(startTime, endTime);
    if (!check.valid) {
      setError(check.error);
      return;
    }
    setSaving(true);
    try {
      const result = await dispatch.setScheduleWindow(dispatchId, { startTime, endTime });
      onChanged?.(result?.data?.schedule_window ?? null);
      setEditing(false);
    } catch (err) {
      setError(err.message || "The schedule window could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  async function clear() {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const result = await dispatch.setScheduleWindow(dispatchId, {});
      onChanged?.(result?.data?.schedule_window ?? null);
      setStartTime("");
      setEndTime("");
      setEditing(false);
    } catch (err) {
      setError(err.message || "The schedule window could not be cleared.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="schedule-window-title" className="border-y border-orac-border-default bg-orac-canvas px-5 py-5" data-evidence="dispatch-schedule-window">
      <h2 id="schedule-window-title" className="text-ux-h3 font-semibold text-orac-text-primary">Shift schedule window</h2>
      <p className="mt-1 text-ux-secondary text-orac-text-muted">
        Local shift start/end time, set by Operations only. Used only for display here -- no hours, overtime, pay, or billing figure is calculated from it.
      </p>

      {!editing && scheduleWindow && (
        <p className="mt-3 text-ux-body text-orac-text-primary" data-evidence="schedule-window-value">
          {scheduleWindow.start_time}{"–"}{scheduleWindow.end_time}
          {scheduleWindow.crosses_midnight ? " (ends the following day)" : ""}
        </p>
      )}
      {!editing && !scheduleWindow && (
        <p className="mt-3 text-ux-body text-orac-text-muted" data-evidence="schedule-window-missing">
          No schedule window set.
        </p>
      )}

      {canManage && !editing && (
        <Button type="button" variant="secondary" size="sm" className="mt-3" onClick={() => setEditing(true)}>
          {scheduleWindow ? "Edit window" : "Set window"}
        </Button>
      )}

      {canManage && editing && (
        <div className="mt-3 space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <Field id="schedule-window-start" label="Start time" required>
              <Input id="schedule-window-start" type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} disabled={saving} />
            </Field>
            <Field id="schedule-window-end" label="End time" required>
              <Input id="schedule-window-end" type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} disabled={saving} />
            </Field>
          </div>
          {error && <p className="text-ux-secondary font-semibold text-orac-danger-text" role="alert">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="primary" size="sm" disabled={saving} onClick={save}>
              {saving ? "Saving..." : "Save"}
            </Button>
            {scheduleWindow && <Button type="button" variant="danger" size="sm" disabled={saving} onClick={clear}>Clear window</Button>}
            <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={resetToCurrent}>Cancel</Button>
          </div>
        </div>
      )}
    </section>
  );
}
