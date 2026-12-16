import React, { useEffect, useMemo, useRef, useState } from "react";
import Modal from "./Modal.jsx";
import SearchableSelect from "./SearchableSelect.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";
import PaperPhotoField from "./PaperPhotoField.jsx";
import { collections, dispatch, paperFiles, technicianProfiles } from "../api/client.js";
import { displayTrade } from "../constants/trades.js";
import { totalHours, reviewHints, newRequestId } from "../lib/timesheetFormLogic.js";
import { saveDraft, loadDraft, clearDraft } from "../offlineDraftModel.js";
import {
  EMPTY_PAPER_FORM, technicianOptions, validatePaperEntry, buildPaperPayload
} from "../lib/paperEntryLogic.js";

// Sales Desk "Add Timesheet (Paper Entry)": records a signed paper timesheet received from a
// field supervisor, with the paper evidence (booklet / sheet reference, who signed, scan).
// It creates the SAME Timesheet record as the on-site form, through the same endpoint; the
// server decides what is accepted. There is no rate, amount or cost field here.

const inputCls = "min-h-11 min-w-0 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-orac-blue focus:outline-none focus:ring-2 focus:ring-orac-blue/20 dark:bg-transparent";
const labelCls = "mb-1 block text-sm font-semibold text-gray-600";
const readOnlyCls = "w-full rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700 cursor-default focus:outline-none";

function storage() { try { return window.localStorage; } catch { return null; } }

export default function PaperEntryModal({ isOpen, onClose, user, dispatches, worksheets, onSaved }) {
  const [form, setForm] = useState(EMPTY_PAPER_FORM());
  const [users, setUsers] = useState([]);
  const [profiles, setProfiles] = useState([]);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);
  const isSubmittedRef = useRef(false);

  // Fresh form each time it opens; load draft memory if available
  useEffect(() => {
    if (!isOpen) return;
    isSubmittedRef.current = false;
    setError(""); setNote("");
    const saved = loadDraft(storage(), user.id, "paper_timesheet", "new");
    if (saved?.data?.form) {
      setForm({ ...EMPTY_PAPER_FORM(), ...saved.data.form, client_request_id: saved.data.form.client_request_id || newRequestId(), signed_copy_image: "" });
      setNote("Restored your draft on this device. Attach the photo again before submitting.");
    } else {
      setForm({ ...EMPTY_PAPER_FORM(), client_request_id: newRequestId() });
    }
    let alive = true;
    Promise.all([
      collections.list("users").catch(() => []),
      technicianProfiles.list().catch(() => [])
    ]).then(([u, p]) => {
      if (!alive) return;
      setUsers(Array.isArray(u) ? u : []);
      setProfiles(Array.isArray(p) ? p : []);
    });
    return () => { alive = false; };
  }, [isOpen, user.id]);

  // Unsent draft text is saved on this device to protect user input (prevent ghost re-saving on submit)
  useEffect(() => {
    if (!isOpen || isSubmittedRef.current) return;
    if (form.paper_reference || form.technician_id || form.dispatch_card_id || form.activity || form.normal || form.ot_15 || form.ot_20) {
      const { signed_copy_image, ...text } = form;
      saveDraft(storage(), user.id, "paper_timesheet", "new", { form: text });
    }
  }, [form, isOpen, user.id]);

  const technicians = useMemo(() => technicianOptions(users, worksheets, profiles), [users, worksheets, profiles]);
  const tech = technicians.find((t) => t.id === form.technician_id) || null;

  const techOptions = useMemo(() => technicians.map((t) => ({
    value: t.id,
    label: `[${t.trade || "Unclassified"}] ${t.name}${t.staff_id ? ` (Staff ID ${t.staff_id})` : ""}${t.worker_type === "contractor" ? " [Contractor]" : ""}`
  })), [technicians]);

  const dispatchOptions = useMemo(() => (dispatches || []).map((d) => ({
    value: d.id,
    label: d.dispatch_number || d.title || d.id
  })), [dispatches]);

  const set = (patch) => setForm((p) => ({ ...p, ...patch }));
  const total = totalHours(form);
  const hints = reviewHints(form);

  function handleClearDraft() {
    clearDraft(storage(), user.id, "paper_timesheet", "new");
    setForm({ ...EMPTY_PAPER_FORM(), client_request_id: newRequestId() });
    setNote("");
  }

  async function save(submit) {
    const errors = validatePaperEntry(form, tech, { submit, role: user.role });
    if (errors.length) { setError(errors[0]); return; }
    setBusy(true); setError("");
    try {
      // The signed copy is stored once on its own, then linked, so a large photo never travels inside the form.
      const file = form.signed_copy_image ? await paperFiles.upload(form.dispatch_card_id, form.signed_copy_image) : null;
      await dispatch.createWorksheet(form.dispatch_card_id, buildPaperPayload(form, tech, { submit, role: user.role, paperFileId: file?.id }));
      isSubmittedRef.current = true;
      clearDraft(storage(), user.id, "paper_timesheet", "new");
      setForm({ ...EMPTY_PAPER_FORM(), client_request_id: newRequestId() });
      setNote("");
      onSaved(submit
        ? `Paper timesheet ${form.paper_reference.trim()} submitted. It now follows the normal acknowledgement and approval steps.`
        : `Paper timesheet ${form.paper_reference.trim()} saved as a Draft.`);
      onClose();
    } catch (err) {
      setError(err.message || "The paper timesheet could not be saved.");
    } finally { setBusy(false); }
  }

  return (
    <Modal title="Add Timesheet (Paper Entry)" isOpen={isOpen} onClose={onClose} size="xl">
      <form onSubmit={(e) => { e.preventDefault(); save(false); }} className="space-y-5">
        <p className="text-ux-secondary text-gray-600 dark:text-slate-300">
          Choose the Job Card and technician, then enter the hours from the signed paper.
        </p>
        {note && (
          <div className="flex items-center justify-between rounded-lg bg-sky-50 p-3 text-xs text-sky-900 border border-sky-200 dark:bg-sky-950/40 dark:text-sky-200">
            <span>{note}</span>
            <button
              type="button"
              onClick={handleClearDraft}
              className="ml-2 font-semibold text-sky-700 underline hover:text-sky-900 dark:text-sky-300"
            >
              Clear Draft
            </button>
          </div>
        )}
        {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</div>}

        <fieldset className="space-y-4">
          <legend className="text-sm font-semibold text-gray-500">Job Card and date</legend>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="pe-dispatch" className={labelCls}>Job Card <span className="text-red-600">*</span></label>
              <SearchableSelect
                id="pe-dispatch"
                ariaLabel="Job Card"
                placeholder="Search Job Card number..."
                emptyLabel="No matching dispatch"
                options={dispatchOptions}
                value={form.dispatch_card_id}
                onChange={(val) => set({ dispatch_card_id: val })}
              />
            </div>
            <div>
              <label htmlFor="pe-date" className={labelCls}>Work date <span className="text-red-600">*</span></label>
              <input id="pe-date" type="date" required value={form.work_date} onChange={(e) => set({ work_date: e.target.value })} className={inputCls} />
            </div>
          </div>
        </fieldset>

        <fieldset className="space-y-4">
          <legend className="text-sm font-semibold text-gray-500">Technician</legend>
          <div>
            <label htmlFor="pe-tech" className={labelCls}>Technician <span className="text-red-600">*</span></label>
            <SearchableSelect
              id="pe-tech"
              ariaLabel="Technician"
              placeholder="Search technician by name, trade or ID..."
              emptyLabel="No technician matches"
              options={techOptions}
              value={form.technician_id}
              onChange={(val) => {
                const picked = technicians.find((x) => x.id === val);
                set({
                  technician_id: val,
                  technician_trade: picked?.trade || "",
                  national_id: picked?.national_id || "",
                  worker_name: picked?.name || "",
                  worker_type: picked?.worker_type || "permanent"
                });
              }}
            />
            {technicians.length === 0 && <p className="mt-1 text-xs text-amber-800">No technicians are available to your account yet. Ask an Admin to check the technician list.</p>}
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="pe-worker-name" className={labelCls}>Worker Name</label>
              <input id="pe-worker-name" readOnly aria-readonly="true" value={tech ? tech.name : ""} placeholder="Fills in from technician" className={readOnlyCls} />
            </div>
            <div>
              <label htmlFor="pe-trade" className={labelCls}>Trade</label>
              <input id="pe-trade" readOnly aria-readonly="true" value={tech ? displayTrade(tech.trade) : ""} placeholder="Fills in from technician" className={readOnlyCls} />
            </div>
            <div>
              <label htmlFor="pe-staff-id" className={labelCls}>Staff ID</label>
              <input id="pe-staff-id" readOnly aria-readonly="true" value={tech ? (tech.staff_id || "Not issued") : ""} placeholder="Fills in from technician" className={readOnlyCls} />
            </div>
          </div>
        </fieldset>

        <fieldset className="space-y-4">
          <legend className="text-sm font-semibold text-gray-500">Hours worked</legend>
          <div>
            <label htmlFor="pe-activity" className={labelCls}>Work description</label>
            <textarea id="pe-activity" rows={3} required value={form.activity} onChange={(e) => set({ activity: e.target.value })} className={inputCls} />
          </div>
          <div>
            <p id="pe-time-help" className="mb-2 text-ux-caption text-gray-500">Enter start and end times if they are written on the signed sheet.</p>
            <div className="grid grid-cols-2 gap-3">
              <Field id="pe-start-time" label="Start time">
                <Input id="pe-start-time" type="time" aria-describedby="pe-time-help" value={form.start_time} onChange={(e) => set({ start_time: e.target.value })} className="min-w-0" />
              </Field>
              <Field id="pe-end-time" label="End time">
                <Input id="pe-end-time" type="time" aria-describedby="pe-time-help" value={form.end_time} onChange={(e) => set({ end_time: e.target.value })} className="min-w-0" />
              </Field>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            {[["normal", "Normal"], ["ot_15", "1.5"], ["ot_20", "2.0"]].map(([k, label]) => (
              <div key={k}>
                <label htmlFor={`pe-${k}`} className={labelCls}>{label}</label>
                <input id={`pe-${k}`} type="number" inputMode="decimal" min="0" max="24" step="0.25" value={form[k]} onChange={(e) => set({ [k]: e.target.value })} className={inputCls} />
              </div>
            ))}
          </div>
          <p className="text-sm text-gray-600" aria-live="polite">Total: <strong>{Number.isFinite(total) ? total : "-"}</strong> hours. Type the classes shown on the paper.</p>
          {hints.map((h) => <p key={h} className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900">{h}</p>)}
        </fieldset>

        <fieldset className="space-y-4">
          <legend className="text-sm font-semibold text-gray-500">Paper evidence</legend>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="pe-ref" className={labelCls}>Physical Booklet / Sheet Ref # <span className="text-red-600">*</span></label>
              <input id="pe-ref" required maxLength={200} value={form.paper_reference} onChange={(e) => set({ paper_reference: e.target.value })} placeholder="Booklet #42 - Sheet 15" className={inputCls} />
            </div>
            <div>
              <label htmlFor="pe-signer" className={labelCls}>Client representative who signed <span className="text-red-600">*</span></label>
              <input id="pe-signer" required maxLength={120} value={form.client_signatory} onChange={(e) => set({ client_signatory: e.target.value })} placeholder="Eng. T. Moyo - Plant Manager" className={inputCls} />
            </div>
          </div>
          <div>
            <span className={labelCls}>Attach Scanned Copy / Photo</span>
            <PaperPhotoField value={form.signed_copy_image} onChange={(value) => set({ signed_copy_image: value })} onError={setError} onBusyChange={setScanBusy} mode="sheet" idPrefix="pe-scan" />
            <p className="mt-1 text-xs text-gray-500">Needed before you submit. You can save a draft and add it later.</p>
          </div>
        </fieldset>

        <div className="flex flex-col gap-3 border-t border-gray-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            {(form.paper_reference || form.technician_id || form.dispatch_card_id || form.activity || form.normal || form.ot_15 || form.ot_20) && (
              <button
                type="button"
                onClick={handleClearDraft}
                className="min-h-[44px] px-2 text-sm font-semibold text-red-600 hover:text-red-800"
              >
                Clear Draft
              </button>
            )}
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
            <button type="button" onClick={onClose} className="min-h-[44px] px-4 text-sm font-medium text-gray-600">Cancel</button>
            <button type="submit" disabled={busy || scanBusy} className="min-h-[44px] rounded-lg border border-gray-300 bg-white px-5 text-ux-secondary font-semibold text-gray-700 disabled:opacity-50 dark:bg-transparent dark:text-slate-200">{busy ? "Saving..." : "Save as draft"}</button>
            <button type="button" disabled={busy || scanBusy} onClick={() => save(true)} className="min-h-[44px] rounded-lg bg-orac-blue px-5 text-ux-secondary font-semibold text-white disabled:opacity-50">Submit paper entry</button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
