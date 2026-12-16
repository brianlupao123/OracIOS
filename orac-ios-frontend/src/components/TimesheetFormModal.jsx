import React, { useEffect, useMemo, useRef, useState } from "react";
import Modal from "./Modal.jsx";
import Button from "./ui/Button.jsx";
import Notice from "./ui/Notice.jsx";
import SearchableSelect from "./SearchableSelect.jsx";
import PaperPhotoField from "./PaperPhotoField.jsx";
import { hasPaperEvidence } from "../lib/paperPhoto.js";
import { canContinueOwnPaperEntry } from "../lib/paperEntryLogic.js";
import { attendancePortal, dispatch, worksheets, technicianProfiles } from "../api/client.js";
import { formatDateTime } from "../lib/format.js";
import { saveDraft, loadDraft, clearDraft } from "../offlineDraftModel.js";
import { enqueueTimesheet, isNetworkError, loadDispatchOptions, cacheTechnicianOptions, loadTechnicianOptions } from "../offlineTimesheetOutbox.js";
import { notifyOutboxChanged } from "../offlineOutboxSync.js";
import { canPickTechnician, normalizeTechnicianProfiles, technicianOptions, identityFromTechnician, EMPTY_TECHNICIAN_IDENTITY } from "../lib/technicianPickerLogic.js";
import {
  EMPTY_TIMESHEET_FORM, newRequestId, timesheetPrefillFromAttendance, attachClockEvidence, isSplitClockDay, totalHours, reviewHints, validateTimesheetForm, buildTimesheetPayload, formFromTimesheet, isTimesheetV2
} from "../lib/timesheetFormLogic.js";

// The ONE Timesheet form: job/dispatch, client (from the job), worker (picked from the Technician list; name,
// trade and national ID fill in read-only), work description,
// materials, Normal / 1.5 / 2.0 hours, the worker's sign-off, then the existing customer acknowledgement
// and Supervisor review. Works without a connection: an unsent Timesheet is kept on this device and sent
// automatically, once, when the connection returns (see offlineTimesheetOutbox.js).
// There is no rate, amount or cost field anywhere on this form.

export const OFFLINE_SAVED_MESSAGE = "No network detected. Timesheet saved securely to device outbox.";
const STAFF_ROLES = ["Admin", "Operations", "Supervisor"];
function storage() { try { return window.localStorage; } catch { return null; } }
const attendanceDraftKey = (clockOutEventId) => `attendance-${clockOutEventId}`;
export function hasAttendanceTimesheetDraft(userId, clockOutEventId) {
  return Boolean(loadDraft(storage(), userId, "timesheet", attendanceDraftKey(clockOutEventId)));
}
const inputCls = "w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-orac-blue focus:outline-none focus:ring-2 focus:ring-orac-blue/20";
const labelCls = "mb-1 block text-sm font-semibold text-gray-600";
const readOnlyCls = "w-full rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700 cursor-default focus:outline-none";

export default function TimesheetFormModal({ isOpen, onClose, user, dispatches, editing, onSaved, attendanceContext }) {
  const [form, setForm] = useState(EMPTY_TIMESHEET_FORM());
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const isSubmittedRef = useRef(false);
  const isStaff = STAFF_ROLES.includes(user.role);
  const online = typeof navigator === "undefined" ? true : navigator.onLine !== false;
  const canPick = canPickTechnician(user.role);
  const [technicians, setTechnicians] = useState([]);
  const [techStatus, setTechStatus] = useState("idle"); // idle | loading | live | cached | error
  const [clockEvidence, setClockEvidence] = useState([]);
  const [verifiedAttendance, setVerifiedAttendance] = useState(undefined);
  const [scheduleWindow, setScheduleWindow] = useState(undefined); // undefined = not fetched yet; null = fetched, none set
  const draftKey = attendanceContext ? attendanceDraftKey(attendanceContext.clockOutEventId) : "new";

  const dispatchOptions = useMemo(() => {
    const live = (dispatches || []).map((d) => ({ id: d.id, label: d.dispatch_number || d.title || d.id }));
    return live.length ? live : loadDispatchOptions(storage(), user.id);
  }, [dispatches, user.id, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    isSubmittedRef.current = false;
    setError(""); setNote("");
    if (editing) { setForm({ ...formFromTimesheet(editing), client_request_id: "" }); return; }
    const saved = loadDraft(storage(), user.id, "timesheet", draftKey);
    setForm({
      ...EMPTY_TIMESHEET_FORM(), ...(saved?.data?.form || {}),
      client_request_id: saved?.data?.form?.client_request_id || newRequestId(),
      signed_copy_image: "", employee_attest: false,
      ...(attendanceContext ? {
        dispatch_card_id: attendanceContext.dispatchCardId,
        work_date: attendanceContext.workDate,
        client_request_id: `ts-attendance-${attendanceContext.clockOutEventId}`,
        employee_name: user.name || "",
        attendance_evidence_ids: []
      } : {})
    });
    if (saved) setNote("Restored an unsent draft saved on this device. The worker's declaration must be given again.");
  }, [isOpen, editing, user.id, user.name, attendanceContext, draftKey]);

  // Technician list for the picker: the device copy shows at once (so it works offline), then the live
  // list replaces it when online. A failed refresh keeps the device copy rather than an empty picker.
  useEffect(() => {
    if (!isOpen || editing || !canPick) return undefined;
    let cancelled = false;
    const cached = normalizeTechnicianProfiles(loadTechnicianOptions(storage(), user.id));
    setTechnicians(cached);
    setTechStatus(cached.length ? "cached" : "loading");
    if (online) {
      setTechStatus((s) => (s === "cached" ? s : "loading"));
      technicianProfiles.list()
        .then((data) => {
          if (cancelled) return;
          const live = normalizeTechnicianProfiles(data);
          setTechnicians(live); setTechStatus("live");
          cacheTechnicianOptions(storage(), user.id, live);
        })
        .catch(() => { if (!cancelled) setTechStatus(cached.length ? "cached" : "error"); });
    } else if (!cached.length) setTechStatus("error");
    return () => { cancelled = true; };
  }, [isOpen, editing, canPick, user.id, online]);

  // Unsent text is kept on this device. The declaration and photo are never stored in the draft.
  useEffect(() => {
    if (!isOpen || editing || isSubmittedRef.current) return;
    if (form.activity || form.normal || form.ot_15 || form.ot_20 || form.technician_id) {
      const { signed_copy_image, employee_attest, ...text } = form;
      saveDraft(storage(), user.id, "timesheet", draftKey, { form: text });
    }
  }, [form, isOpen, editing, user.id, draftKey]);

  const evidenceTechId = form.worker_type === "contractor"
    ? ""
    : (user.role === "Technician" ? user.id : form.technician_id);

  useEffect(() => {
    if (!isOpen || !online || !form.dispatch_card_id || !/^\d{4}-\d{2}-\d{2}$/.test(form.work_date || "") || !evidenceTechId) {
      setClockEvidence([]);
      setScheduleWindow(undefined);
      return undefined;
    }
    let cancelled = false;
    attendancePortal.timesheetEvidence({
      dispatchCardId: form.dispatch_card_id,
      workDate: form.work_date,
      technicianId: evidenceTechId
    })
      .then((res) => {
        if (cancelled) return;
        const sessions = Array.isArray(res?.sessions) ? res.sessions : [];
        setClockEvidence(sessions);
        if (attendanceContext) {
          const match = res?.dispatch_card_id === attendanceContext.dispatchCardId
            ? timesheetPrefillFromAttendance(attendanceContext, sessions) : null;
          setVerifiedAttendance(match);
          if (match) {
            setForm((current) => ({
              ...current,
              ...(!current.start_time && !current.end_time ? match : {}),
              attendance_evidence_ids: match.attendance_evidence_ids
            }));
          }
        }
        // RATE-1: read-only display. null means fetched-and-absent; never a guessed window.
        setScheduleWindow(res?.schedule_window ?? null);
      })
      .catch(() => {
        if (!cancelled) {
          setClockEvidence([]);
          setScheduleWindow(undefined);
          if (attendanceContext) setVerifiedAttendance(null);
        }
      });
    return () => { cancelled = true; };
  }, [isOpen, online, form.dispatch_card_id, form.work_date, evidenceTechId, attendanceContext]);

  const set = (patch) => setForm((p) => ({ ...p, ...patch }));
  const pickTechnician = (id) => set(identityFromTechnician(technicians, id));
  const setWorkerType = (worker_type) => set({ worker_type, ...EMPTY_TECHNICIAN_IDENTITY(), ...(worker_type === "technician" ? { worker_category: "" } : {}) });
  const techOptions = useMemo(() => technicianOptions(technicians), [technicians]);
  const showPicker = canPick && !editing && form.worker_type !== "contractor";
  const showIdentity = form.technician_id || (editing && (form.worker_name || form.technician_trade || form.national_id));
  const total = totalHours(form);
  const hints = reviewHints(form);

  function setMaterial(i, patch) { setForm((p) => ({ ...p, materials: p.materials.map((m, k) => (k === i ? { ...m, ...patch } : m)) })); }

  async function save(submit) {
    if (attendanceContext && !verifiedAttendance) {
      setError("Verify this attendance session online before saving.");
      return;
    }
    const errors = validateTimesheetForm(form, { submit, role: user.role, requireTechnician: showPicker });
    if (errors.length) { setError(errors[0]); return; }
    setBusy(true); setError("");
    try {
      if (editing) {
        // The technician is fixed once the Timesheet exists: identity fields are not resent on edit.
        const ownPaperDraft = canContinueOwnPaperEntry(user, editing);
        const editForm = ownPaperDraft ? {
          ...form,
          employee_attest: false,
          employee_name: form.signed_copy_image ? form.employee_name || form.worker_name : ""
        } : form;
        const { client_request_id, submit: _s, captured_offline_at, technician_id: _t, technician_trade: _tt, national_id: _n, ...update } = buildTimesheetPayload(editForm, { submit: false, role: user.role });
        await worksheets.update(editing.id, update);
        onSaved("Timesheet updated.");
        onClose();
        return;
      }
      const body = buildTimesheetPayload(form, { submit, role: user.role });
      const reference = body.client_request_id;
      if (!online) return queue(form.dispatch_card_id, { ...body, captured_offline_at: new Date().toISOString() }, submit);
      try {
        await dispatch.createWorksheet(form.dispatch_card_id, body);
        isSubmittedRef.current = true;
        clearDraft(storage(), user.id, "timesheet", draftKey);
        setForm({ ...EMPTY_TIMESHEET_FORM(), client_request_id: newRequestId() });
        setNote("");
        onSaved(submit ? "Timesheet submitted. The customer representative is asked to acknowledge it next." : "Timesheet saved as a Draft.");
        onClose();
      } catch (err) {
        if (isNetworkError(err) && !err.sessionExpired) return queue(form.dispatch_card_id, { ...body, captured_offline_at: new Date().toISOString() }, submit);
        setError(err.message);
        void reference;
      }
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  function queue(dispatchId, body, submit) {
    const r = enqueueTimesheet(storage(), user.id, { dispatchId, body });
    if (!r.ok) { setError(r.error); return; }
    isSubmittedRef.current = true;
    clearDraft(storage(), user.id, "timesheet", draftKey);
    notifyOutboxChanged();
    onSaved(OFFLINE_SAVED_MESSAGE, { queued: true, asDraft: !submit });
    onClose();
  }

  const editingLegacy = editing && !isTimesheetV2(editing);

  return (
    <Modal title={editing ? "Edit Timesheet" : "Create Timesheet"} isOpen={isOpen} onClose={onClose} size="xl">
      <form onSubmit={(e) => { e.preventDefault(); save(false); }} className="space-y-5">
        {!online && <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">You are offline. This Timesheet will be kept on this device and sent when the connection returns. The server still checks it before anyone can approve it.</p>}
        {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</div>}
        {note && (
          <div role="status" className="flex items-center justify-between rounded-lg bg-sky-50 p-3 text-xs text-sky-900 border border-sky-200">
            <span>{note}</span>
            <button
              type="button"
              onClick={() => {
                clearDraft(storage(), user.id, "timesheet", draftKey);
                if (attendanceContext) { onClose(); return; }
                setForm({ ...EMPTY_TIMESHEET_FORM(), client_request_id: newRequestId() });
                setNote("");
              }}
              className="ml-2 font-semibold text-sky-700 underline hover:text-sky-900"
            >
              Clear Draft
            </button>
          </div>
        )}
        {editingLegacy && <p className="rounded-lg bg-sky-50 p-3 text-xs text-sky-900">This Timesheet was recorded before Normal / 1.5 / 2.0 hours were captured. Enter the breakdown to bring it up to date.</p>}

        <fieldset className="space-y-4">
          <legend className="text-sm font-semibold text-gray-500">Dispatch &amp; date</legend>
          <div>
            <label htmlFor="ts-dispatch" className={labelCls}>Job (dispatch card)</label>
            <select id="ts-dispatch" required disabled={Boolean(editing || attendanceContext)} value={form.dispatch_card_id} onChange={(e) => set({ dispatch_card_id: e.target.value })} className={inputCls}>
              <option value="">Select a job</option>
              {attendanceContext && !dispatchOptions.some((item) => item.id === attendanceContext.dispatchCardId) && (
                <option value={attendanceContext.dispatchCardId}>{attendanceContext.dispatchCardId}</option>
              )}
              {dispatchOptions.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
            </select>
            <p className="mt-1 text-xs text-gray-500">The client comes from the job. Jobs are remembered on this device so you can start a Timesheet offline.</p>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="ts-date" className={labelCls}>Work date</label>
              <input id="ts-date" type="date" required readOnly={Boolean(attendanceContext)} value={form.work_date} onChange={(e) => set({ work_date: e.target.value })} className={inputCls} />
            </div>
            <div>
              <label htmlFor="ts-start" className={labelCls}>Start time</label>
              <input id="ts-start" type="time" value={form.start_time} onChange={(e) => set({ start_time: e.target.value })} className={inputCls} />
            </div>
            <div>
              <label htmlFor="ts-end" className={labelCls}>End time</label>
              <input id="ts-end" type="time" value={form.end_time} onChange={(e) => set({ end_time: e.target.value })} className={inputCls} />
            </div>
          </div>
          {scheduleWindow !== undefined && (
            scheduleWindow
              ? <p className="text-ux-caption text-orac-text-secondary" data-evidence="timesheet-schedule-window">
                  Dispatch scheduled shift: {scheduleWindow.start_time}{"–"}{scheduleWindow.end_time}{scheduleWindow.crosses_midnight ? " (next day)" : ""}. Reference only -- hours below are still entered and confirmed manually.
                </p>
              : <p className="text-ux-caption text-orac-text-secondary" data-evidence="timesheet-schedule-window-missing">
                  No schedule is set for this Job Card. Hours must be entered manually below.
                </p>
          )}
          {attendanceContext && (
            <Notice variant={verifiedAttendance === null ? "error" : "info"}>
              {verifiedAttendance === null || (!online && !verifiedAttendance)
                ? "This attendance session could not be verified. Reopen the Timesheet when connected."
                : verifiedAttendance
                  ? "Attendance is linked. Confirm your worked hours and describe the work completed."
                  : "Checking attendance for this Job Card."}
            </Notice>
          )}
          {!attendanceContext && clockEvidence.length > 0 && (
            <Notice variant="info" data-evidence="timesheet-attendance-evidence">
              <div className="space-y-2 text-ux-body">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">Clock attendance evidence on file ({clockEvidence.length} session{clockEvidence.length === 1 ? "" : "s"})</span>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => set(attachClockEvidence(form, clockEvidence))}
                  >
                    {form.attendance_evidence_ids?.length ? "Attendance linked" : isSplitClockDay(clockEvidence) ? "Attach evidence" : "Attach evidence & prefill clock window"}
                  </Button>
                </div>
                {isSplitClockDay(clockEvidence) && (
                  <p className="font-medium" data-evidence="timesheet-split-sessions">
                    More than one clock session is on file for this day. The Timesheet holds one start and end, so it is not filled from the clock. Enter the times and the break from the sessions below.
                  </p>
                )}
                {clockEvidence.map((s, idx) => (
                  <div key={s.event_ids?.join("-") || idx}>
                    {s.clock_in ? `In: ${formatDateTime(s.clock_in.server_time)}` : "In: missing"} · {s.clock_out ? `Out: ${formatDateTime(s.clock_out.server_time)}` : "Out: open"} · Reference only — enter and confirm hours manually below.
                  </div>
                ))}
              </div>
            </Notice>
          )}
        </fieldset>

        <fieldset className="space-y-4">
          <legend className="text-sm font-semibold text-gray-500">Worker</legend>
          {attendanceContext && (
            <p className="text-ux-body text-orac-text-secondary">
              {user.name} · Technician{attendanceContext.trade && ` · ${attendanceContext.trade}`}
              {attendanceContext.staffId && ` · Staff ID ${attendanceContext.staffId}`}
            </p>
          )}
          {isStaff && !editing && (
            <div>
              <label htmlFor="ts-worker-type" className={labelCls}>Who did the work</label>
              <select id="ts-worker-type" value={form.worker_type} onChange={(e) => setWorkerType(e.target.value)} className={inputCls}>
                <option value="technician">A Technician (pick from the list)</option>
                <option value="contractor">A contractor without an account (enter by name)</option>
              </select>
            </div>
          )}
          {showPicker && (
            <div>
              <label htmlFor="ts-technician" className={labelCls}>Technician</label>
              <SearchableSelect
                id="ts-technician"
                ariaLabel="Technician"
                placeholder={techStatus === "loading" ? "Loading technicians..." : "Select a technician"}
                emptyLabel="No technician matches"
                options={techOptions}
                value={form.technician_id}
                onChange={pickTechnician}
                disabled={techStatus === "loading" && !techOptions.length}
              />
              <p className="mt-1 text-xs text-gray-500" aria-live="polite">
                {techStatus === "cached" && "Showing the technician list saved on this device. It refreshes when you are online. "}
                {techStatus === "error" && "The technician list could not be loaded and none is saved on this device. Connect and reopen this form. "}
                Type a name, trade or ID number to search. Name, trade and ID fill in below.
              </p>
            </div>
          )}
          {isStaff && !editing && form.worker_type === "contractor" && (
            <div>
              <label htmlFor="ts-worker-name" className={labelCls}>Contractor name</label>
              <input id="ts-worker-name" value={form.worker_name} onChange={(e) => set({ worker_name: e.target.value })} className={inputCls} />
            </div>
          )}
          {showIdentity && form.worker_type !== "contractor" && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label htmlFor="ts-worker-fullname" className={labelCls}>Full name</label>
                <input id="ts-worker-fullname" readOnly aria-readonly="true" value={form.worker_name} className={readOnlyCls} />
              </div>
              <div>
                <label htmlFor="ts-worker-trade" className={labelCls}>Trade</label>
                <input id="ts-worker-trade" readOnly aria-readonly="true" value={form.technician_trade || "Unclassified"} className={readOnlyCls} />
              </div>
              <div>
                <label htmlFor="ts-worker-nid" className={labelCls}>National ID</label>
                <input id="ts-worker-nid" readOnly aria-readonly="true" value={form.national_id || "Not on file"} className={readOnlyCls} />
              </div>
            </div>
          )}
          {!showPicker && form.worker_type !== "contractor" && !showIdentity && (
            <div>
              <label htmlFor="ts-category" className={labelCls}>Trade (optional)</label>
              <input id="ts-category" value={form.worker_category} onChange={(e) => set({ worker_category: e.target.value })} className={inputCls} />
            </div>
          )}
          {form.worker_type === "contractor" && (
            <div>
              <label htmlFor="ts-category" className={labelCls}>Trade (optional)</label>
              <input id="ts-category" value={form.worker_category} onChange={(e) => set({ worker_category: e.target.value })} className={inputCls} />
            </div>
          )}
        </fieldset>

        <fieldset className="space-y-4">
          <legend className="text-sm font-semibold text-gray-500">Work details</legend>
          <div>
            <label htmlFor="ts-activity" className={labelCls}>Work description</label>
            <textarea id="ts-activity" rows={3} required value={form.activity} onChange={(e) => set({ activity: e.target.value })} className={inputCls} />
          </div>
          <div>
            <label htmlFor="ts-outcomes" className={labelCls}>Outcomes (optional)</label>
            <textarea id="ts-outcomes" rows={2} value={form.outcomes} onChange={(e) => set({ outcomes: e.target.value })} className={inputCls} />
          </div>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold text-gray-500">Hours</legend>
          <p id="timesheet-hours-hint" className="text-ux-secondary text-orac-text-secondary">
            Enter actual hours in each band. For example, enter 8 normal hours and 1.5 hours in the 1.5× overtime band without multiplying them.
          </p>
          <div className="grid grid-cols-3 gap-3">
            {[["normal", "Normal"], ["ot_15", "1.5"], ["ot_20", "2.0"]].map(([k, label]) => (
              <div key={k}>
                <label htmlFor={`ts-${k}`} className={labelCls}>{label}</label>
                <input id={`ts-${k}`} aria-describedby="timesheet-hours-hint" type="number" inputMode="decimal" min="0" max="24" step="0.25" value={form[k]} onChange={(e) => set({ [k]: e.target.value })} className={inputCls} />
              </div>
            ))}
          </div>
          <p className="text-sm text-gray-600" aria-live="polite">Total: <strong>{Number.isFinite(total) ? total : "-"}</strong> hours</p>
          {hints.map((h) => <p key={h} className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900">{h}</p>)}
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold text-gray-500">Materials used (optional)</legend>
          {form.materials.map((m, i) => (
            <div key={i} className="grid grid-cols-[1fr_5rem_5rem_auto] gap-2">
              <input aria-label={`Material ${i + 1} description`} placeholder="Description" value={m.description} onChange={(e) => setMaterial(i, { description: e.target.value })} className={inputCls} />
              <input aria-label={`Material ${i + 1} quantity`} type="number" min="0" step="any" placeholder="Qty" value={m.quantity} onChange={(e) => setMaterial(i, { quantity: e.target.value })} className={inputCls} />
              <input aria-label={`Material ${i + 1} unit`} placeholder="Unit" value={m.unit} onChange={(e) => setMaterial(i, { unit: e.target.value })} className={inputCls} />
              <button type="button" onClick={() => setForm((p) => ({ ...p, materials: p.materials.filter((_, k) => k !== i) }))} className="px-2 text-sm text-red-700">Remove</button>
            </div>
          ))}
          <button type="button" onClick={() => setForm((p) => ({ ...p, materials: [...p.materials, { description: "", quantity: "", unit: "" }] }))} className="text-sm font-semibold text-orac-blue underline">+ Add a material</button>
          <p className="text-xs text-gray-500">Stock is issued and checked through the job's materials panel; this list records what the worker says was used.</p>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold text-gray-500">Signed paper copy (optional)</legend>
          <PaperPhotoField value={form.signed_copy_image} onChange={(v) => set({ signed_copy_image: v })} onError={setError} hasExisting={Boolean(editing) && hasPaperEvidence(editing)} disabled={busy} />
          <p className="text-xs text-gray-500">A clear photo or scan of the paper Timesheet the worker signed. {editing ? "" : "It counts as the worker's sign-off if the declaration below is not ticked. "}Auditors can open it from the Timesheet.</p>
        </fieldset>

        {!editing && (
          <fieldset className="space-y-3">
            <legend className="text-sm font-semibold text-gray-500">Worker sign-off (needed to submit)</legend>
            <p className="text-xs text-gray-500">Tick the declaration below, or attach the signed paper copy in the section underneath.</p>
            <div>
              <label htmlFor="ts-employee" className={labelCls}>Worker's full name</label>
                <input id="ts-employee" value={form.employee_name} readOnly={Boolean(attendanceContext && user.name)} onChange={(e) => set({ employee_name: e.target.value })} className={inputCls} />
            </div>
            <label className="flex items-start gap-2 text-sm text-gray-700">
              <input type="checkbox" checked={form.employee_attest} onChange={(e) => set({ employee_attest: e.target.checked })} className="mt-1" />
              <span>I confirm these hours and this work are correct and were done by the person named above.</span>
            </label>
            <p className="text-xs text-gray-500">After you submit, the customer's representative acknowledges it, then a Supervisor approves it. Those two sign-offs are recorded by their own accounts.</p>
          </fieldset>
        )}

        <div className="flex flex-wrap items-center justify-between border-t border-gray-100 pt-4">
          <div>
            {!editing && (form.activity || form.normal || form.ot_15 || form.ot_20 || form.technician_id) && (
              <button
                type="button"
                onClick={() => {
                  isSubmittedRef.current = true;
                  clearDraft(storage(), user.id, "timesheet", draftKey);
                  if (attendanceContext) { onClose(); return; }
                  setForm({ ...EMPTY_TIMESHEET_FORM(), client_request_id: newRequestId() });
                  setNote("");
                }}
                className="min-h-[44px] px-2 text-sm font-semibold text-red-600 hover:text-red-800"
              >
                Clear Draft
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={onClose} className="min-h-[44px] px-4 text-sm font-medium text-gray-600">Cancel</button>
            <button type="submit" disabled={busy || (attendanceContext && !verifiedAttendance)} className="min-h-[44px] rounded-lg border border-gray-300 bg-white px-5 text-sm font-semibold text-gray-700 disabled:opacity-50">{busy ? "Saving..." : editing ? "Save changes" : "Save as draft"}</button>
            {!editing && <button type="button" disabled={busy || (attendanceContext && !verifiedAttendance)} onClick={() => save(true)} className="min-h-[44px] rounded-lg bg-orac-blue px-5 text-sm font-semibold text-white disabled:opacity-50">Sign and submit</button>}
          </div>
        </div>
      </form>
    </Modal>
  );
}
