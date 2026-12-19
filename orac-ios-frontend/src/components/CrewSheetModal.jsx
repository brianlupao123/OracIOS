import React, { useEffect, useMemo, useRef, useState } from "react";
import Modal from "./Modal.jsx";
import SearchableSelect from "./SearchableSelect.jsx";
import PaperPhotoField from "./PaperPhotoField.jsx";
import Button from "./ui/Button.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";
import Notice from "./ui/Notice.jsx";
import Textarea from "./ui/Textarea.jsx";
import { paperFiles, paperSheets, technicianProfiles } from "../api/client.js";
import { displayTrade } from "../constants/trades.js";
import { newRequestId } from "../lib/timesheetFormLogic.js";
import { saveDraft, loadDraft, clearDraft } from "../offlineDraftModel.js";
import { formatBusinessDate } from "../lib/format.js";
import {
  EMPTY_CREW_SHEET, HOUR_FIELDS, addDay, addNamedWorker, buildCrewSheet, cellKey, cellOf, cellTotal, chooseJob, crewSheetProblems,
  explainRefusedRows, fillEmpty, hasHours, hasTypedContent, linkedWorker, nextJobOnSamePaper, removeDay, removeWorker, requestFor, sheetRows, sheetTotals, typedHours
} from "../lib/crewSheetLogic.js";

// Sales types one signed crew sheet: the Job Card, its crew, the dates and the hours written on the paper, with one
// photo. Each worker and date becomes its own Timesheet. Everything is saved together, or nothing is.

const DRAFT = "paper_crew_sheet";
const storage = () => { try { return window.localStorage; } catch { return null; } };
const hoursId = (dayId, index, field) => `crew-${dayId}-${index}-${field}`;

export default function CrewSheetModal({ isOpen, onClose, user, dispatches, startJob = "", onSaved }) {
  const [form, setForm] = useState(EMPTY_CREW_SHEET());
  const [dayId, setDayId] = useState("d1");
  const [photo, setPhoto] = useState("");
  // The client supervisor signed the paper: that signature is the client's approval (agreed rule). Asked each time, never assumed.
  const [clientSigned, setClientSigned] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [profiles, setProfiles] = useState(null);
  const [named, setNamed] = useState({ name: "", trade: "" });
  const [step, setStep] = useState("enter"); // enter, review, saved
  const [problems, setProblems] = useState([]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const requestRef = useRef(null);
  const topRef = useRef(null);

  const jobs = dispatches || [];
  const job = jobs.find((item) => item.id === form.dispatch_card_id) || null;
  const day = form.days.find((item) => item.id === dayId) || form.days[0];
  const totals = sheetTotals(form);

  useEffect(() => {
    if (!isOpen) return undefined;
    const saved = loadDraft(storage(), user.id, DRAFT, "new");
    const start = saved?.data?.form ? { ...EMPTY_CREW_SHEET(), ...saved.data.form } : EMPTY_CREW_SHEET();
    requestRef.current = saved?.data?.request || null;
    reset(start, saved ? "Your unfinished sheet was restored on this device. Attach the photo again." : "");
    let open = true;
    technicianProfiles.list().catch(() => []).then((list) => {
      if (!open) return;
      setProfiles(list || []);
      // A link from a Job Card opens the sheet on that job, by its number or its record ID.
      const linked = !saved && startJob && jobs.find((item) => item.id === startJob || item.dispatch_number === startJob);
      if (linked) setForm((now) => (now.dispatch_card_id ? now : chooseJob(now, linked, list || [])));
    });
    return () => { open = false; };
  }, [isOpen, user.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!isOpen || step === "saved") return;
    if (hasTypedContent(form)) saveDraft(storage(), user.id, DRAFT, "new", { form, request: requestRef.current });
  }, [form, isOpen, step, user.id]);

  // Each step, and each refusal, starts at the top: the summary or the list of problems is there.
  useEffect(() => {
    if (!problems.length && step === "enter") return;
    topRef.current?.focus({ preventScroll: true });
    topRef.current?.scrollIntoView({ block: "start" });
  }, [problems, step]);

  function reset(next, message = "") {
    setForm(next); setDayId(next.days[0].id); setPhoto(""); setClientSigned(false); setStep("enter"); setProblems([]); setNote(message); setResult(null); setNamed({ name: "", trade: "" });
  }
  function clearSheet() {
    clearDraft(storage(), user.id, DRAFT, "new");
    requestRef.current = null;
    reset(EMPTY_CREW_SHEET());
  }
  const set = (patch) => setForm((now) => ({ ...now, ...patch }));
  const setDay = (patch) => setForm((now) => ({ ...now, days: now.days.map((item) => (item.id === day.id ? { ...item, ...patch } : item)) }));
  const setHours = (worker, field, value) => setForm((now) => ({
    ...now, cells: { ...now.cells, [cellKey(day, worker)]: { ...cellOf(now, day, worker), [field]: typedHours(value) } }
  }));

  function addWorker(outcome) {
    if (outcome.error) { setProblems([outcome.error]); return; }
    setForm(outcome.form); setNamed({ name: "", trade: "" }); setProblems([]);
  }
  function newDay() {
    const next = addDay(form);
    setForm(next); setDayId(next.days[next.days.length - 1].id);
  }
  // Enter and the arrow keys move down a column, as in Excel.
  function moveDown(event, index, field) {
    const step = { Enter: 1, ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    document.getElementById(hoursId(day.id, index + step, field))?.focus();
  }
  function review() {
    const found = crewSheetProblems(form, { today: formatBusinessDate(new Date()) });
    setProblems(found);
    if (!found.length) setStep("review");
  }

  async function save(submit) {
    const signedApproval = submit && clientSigned;
    setBusy(true); setProblems([]);
    try {
      const file = photo ? await paperFiles.upload(form.dispatch_card_id, photo) : null;
      const sheet = { ...buildCrewSheet(form, { submit }), ...(file ? { paper_file_id: file.id } : {}), ...(signedApproval ? { confirm_client_signature: true } : {}) };
      requestRef.current = requestFor(sheet, requestRef.current, newRequestId);
      saveDraft(storage(), user.id, DRAFT, "new", { form, request: requestRef.current });
      const saved = await paperSheets.save({ ...sheet, client_request_id: requestRef.current.id });
      clearDraft(storage(), user.id, DRAFT, "new");
      requestRef.current = null;
      setResult({ ...saved, sent: submit, signed: signedApproval });
      setStep("saved");
      onSaved();
    } catch (err) {
      const refused = explainRefusedRows(form, err.issues);
      setProblems(refused.length ? [err.message, ...refused] : [err.message || "The sheet could not be saved."]);
      if (refused.length) setStep("enter");
    } finally { setBusy(false); }
  }

  const jobOptions = useMemo(() => jobs.map((item) => ({
    value: item.id, label: item.dispatch_number || item.id, hint: [item.title, item.mine_site_name || item.site_name].filter(Boolean).join(", ")
  })), [jobs]);
  const workerOptions = useMemo(() => (profiles || []).filter((profile) => !form.workers.some((worker) => worker.technician_id === profile.id))
    .map((profile) => ({ value: profile.id, label: profile.name, hint: [displayTrade(profile.trade), profile.staff_id && `Staff ID ${profile.staff_id}`].filter(Boolean).join(", ") })), [profiles, form.workers]);

  const example = form.workers.find((worker) => hasHours(cellOf(form, day, worker)));
  const emptyCount = form.workers.filter((worker) => !hasHours(cellOf(form, day, worker))).length;
  const unlisted = totals.unlisted.length > 0 && (
    <Notice variant="warning">
      No worker record: {totals.unlisted.join(", ")}. These hours are saved under the name on the paper, and payroll holds them until the person has a worker record.
    </Notice>
  );

  return (
    <Modal title="Signed crew sheet" isOpen={isOpen} onClose={() => { if (!busy) onClose(); }} size="3xl">
      <div ref={topRef} tabIndex={-1} className="space-y-5 focus:outline-none">
        {problems.length > 0 && (
          <Notice variant="error" title={step === "enter" ? "Check the sheet" : "The sheet was not saved"}>
            <ul className="list-disc space-y-1 pl-5">{problems.slice(0, 12).map((problem) => <li key={problem}>{problem}</li>)}</ul>
            {problems.length > 12 && <p className="mt-1">And {problems.length - 12} more.</p>}
          </Notice>
        )}

        {step === "enter" && (
          <>
            {note && <Notice>{note}</Notice>}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="crew-job" label="Job Card" required>
                <SearchableSelect id="crew-job" ariaLabel="Job Card" placeholder="Type the Job Card number" emptyLabel="No matching Job Card" options={jobOptions} loading={!profiles}
                  value={form.dispatch_card_id} onChange={(id) => setForm((now) => chooseJob(now, jobs.find((item) => item.id === id), profiles || []))} />
              </Field>
              <Field id="crew-reference" label="Booklet and sheet reference" required>
                <Input id="crew-reference" maxLength={200} value={form.paper_reference} onChange={(event) => set({ paper_reference: event.target.value })} />
              </Field>
              <Field id="crew-signatory" label="Client representative who signed" required>
                <Input id="crew-signatory" maxLength={120} value={form.client_signatory} onChange={(event) => set({ client_signatory: event.target.value })} />
              </Field>
            </div>

            <div>
              <p className="mb-1.5 text-ux-label">Photo or scan of the signed sheet</p>
              <PaperPhotoField value={photo} onChange={setPhoto} onError={(message) => setProblems(message ? [message] : [])} onBusyChange={setPhotoBusy} mode="sheet" idPrefix="crew-paper" />
            </div>

            <div className="space-y-4 border-t border-orac-border-default pt-5">
              <div role="group" aria-label="Work dates on this sheet" className="flex flex-wrap gap-2">
                {form.days.map((item, index) => {
                  const count = form.workers.filter((worker) => hasHours(cellOf(form, item, worker))).length;
                  return (
                    <Button key={item.id} size="sm" variant={item.id === day.id ? "primary" : "secondary"} aria-pressed={item.id === day.id} onClick={() => setDayId(item.id)}>
                      {item.date || `Date ${index + 1}`} ({count})
                    </Button>
                  );
                })}
                <Button size="sm" variant="ghost" onClick={newDay}>Add another date</Button>
              </div>

              <div className="grid gap-4 sm:grid-cols-[12rem_1fr]">
                <Field id="crew-date" label="Work date" required>
                  <Input id="crew-date" type="date" max={formatBusinessDate(new Date())} value={day.date} onChange={(event) => setDay({ date: event.target.value })} />
                </Field>
                <Field id="crew-activity" label="Work done on this date" required>
                  <Textarea id="crew-activity" rows={2} maxLength={2000} value={day.activity} onChange={(event) => setDay({ activity: event.target.value })} />
                </Field>
              </div>

              <div>
                <div className="hidden grid-cols-[1fr_repeat(3,5rem)_4rem_5.5rem] gap-2 border-b border-orac-border-default pb-2 text-ux-label sm:grid" aria-hidden="true">
                  <span>Worker</span>{HOUR_FIELDS.map(([field, label]) => <span key={field}>{label}</span>)}<span>Total</span><span />
                </div>
                <ul>
                  {form.workers.map((worker, index) => {
                    const cell = cellOf(form, day, worker);
                    return (
                      <li key={worker.key} className="grid grid-cols-[repeat(3,1fr)_auto] items-end gap-2 border-b border-orac-border-default py-2 sm:grid-cols-[1fr_repeat(3,5rem)_4rem_5.5rem] sm:items-center">
                        <p className="col-span-3 min-w-0 break-words text-ux-body sm:col-span-1">
                          {worker.name}
                          <span className="block text-ux-caption text-orac-text-muted">{worker.technician_id ? displayTrade(worker.trade) : "No worker record"}</span>
                        </p>
                        <Button variant="link" className="justify-self-end sm:order-last" onClick={() => setForm(removeWorker(form, worker))} aria-label={`Remove ${worker.name} from this sheet`}>Remove</Button>
                        {HOUR_FIELDS.map(([field, label]) => (
                          <div key={field}>
                            <label htmlFor={hoursId(day.id, index, field)} className="mb-1 block text-ux-caption text-orac-text-muted sm:sr-only">{label}<span className="sr-only"> hours, {worker.name}</span></label>
                            <Input id={hoursId(day.id, index, field)} inputMode="decimal" autoComplete="off" maxLength={5} value={cell[field] ?? ""}
                              onChange={(event) => setHours(worker, field, event.target.value)} onKeyDown={(event) => moveDown(event, index, field)} onFocus={(event) => event.target.select()} />
                          </div>
                        ))}
                        <span className="self-center text-right text-ux-body font-semibold sm:text-left">{hasHours(cell) && Number.isFinite(cellTotal(cell)) ? `${cellTotal(cell)} h` : ""}</span>
                      </li>
                    );
                  })}
                </ul>
                {form.workers.length === 0 && <p className="py-3 text-ux-body text-orac-text-secondary">{job ? "This Job Card has no assigned crew. Add each worker named on the paper." : "Choose the Job Card to start with its crew."}</p>}
                <p className="mt-2 text-ux-secondary text-orac-text-muted">Leave the hours empty for anyone who did not work on this date.</p>
              </div>

              <div className="flex flex-wrap gap-2">
                {example && emptyCount > 0 && (
                  <Button size="sm" onClick={() => setForm(fillEmpty(form, day, cellOf(form, day, example)))}>
                    Copy {example.name}'s hours to the {emptyCount} empty {emptyCount === 1 ? "row" : "rows"}
                  </Button>
                )}
                {form.days.length > 1 && <Button size="sm" variant="danger" onClick={() => { const next = removeDay(form, day); setForm(next); setDayId(next.days[0].id); }}>Remove this date</Button>}
              </div>

              <div className="grid items-end gap-4 sm:grid-cols-2">
                <Field id="crew-add" label="Add a worker">
                  <SearchableSelect id="crew-add" ariaLabel="Add a worker" placeholder="Search by name, trade or Staff ID" emptyLabel="No matching worker" options={workerOptions} loading={!profiles} value=""
                    onChange={(id) => { const profile = profiles.find((item) => item.id === id); if (profile) setForm((now) => ({ ...now, workers: [...now.workers, linkedWorker(profile)] })); }} />
                </Field>
                <details>
                  <summary className="min-h-11 cursor-pointer py-2.5 text-ux-label text-orac-accent">The name is not in the worker list</summary>
                  <div className="space-y-3 pt-1">
                    <Field id="crew-named" label="Name on the paper"><Input id="crew-named" maxLength={120} value={named.name} onChange={(event) => setNamed({ ...named, name: event.target.value })} /></Field>
                    <Field id="crew-named-trade" label="Trade on the paper"><Input id="crew-named-trade" maxLength={80} value={named.trade} onChange={(event) => setNamed({ ...named, trade: event.target.value })} /></Field>
                    <Button size="sm" onClick={() => addWorker(addNamedWorker(form, named.name, named.trade, profiles || []))}>Add this name</Button>
                  </div>
                </details>
              </div>
              {unlisted}
            </div>

            <div className="flex flex-col gap-3 border-t border-orac-border-default pt-4 sm:flex-row sm:items-center sm:justify-between">
              <p role="status" className="text-ux-body">{totals.rows} {totals.rows === 1 ? "Timesheet" : "Timesheets"}, {Number.isFinite(totals.hours) ? totals.hours : "?"} hours</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="ghost" onClick={clearSheet}>Clear sheet</Button>
                <Button variant="primary" disabled={photoBusy} onClick={review}>Review the sheet</Button>
              </div>
            </div>
          </>
        )}

        {step === "review" && (
          <>
            <p className="text-ux-body">
              {job?.dispatch_number || form.dispatch_card_id}, paper {form.paper_reference}, signed by {form.client_signatory}. {totals.rows} Timesheets for {totals.workers} {totals.workers === 1 ? "worker" : "workers"} on {totals.dates} {totals.dates === 1 ? "date" : "dates"}, {totals.hours} hours in total.
            </p>
            {unlisted}
            {form.days.map((item) => (
              <section key={item.id} aria-label={`Hours on ${item.date}`}>
                <h4 className="text-ux-label">{item.date}</h4>
                <p className="text-ux-secondary text-orac-text-secondary">{item.activity}</p>
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full text-left text-ux-body">
                    <thead><tr className="border-b border-orac-border-default text-ux-label"><th className="py-1.5 pr-3">Worker</th>{HOUR_FIELDS.map(([field, label]) => <th key={field} className="px-2 py-1.5 text-right">{label}</th>)}<th className="py-1.5 pl-2 text-right">Total</th></tr></thead>
                    <tbody>
                      {sheetRows(form).filter((row) => row.day.id === item.id).map(({ worker, cell }) => (
                        <tr key={worker.key} className="border-b border-orac-border-default"><td className="py-1.5 pr-3">{worker.name}</td>{HOUR_FIELDS.map(([field]) => <td key={field} className="px-2 py-1.5 text-right">{cell[field] || "0"}</td>)}<td className="py-1.5 pl-2 text-right font-semibold">{cellTotal(cell)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ))}
            {!photo && <Notice variant="warning">No photo is attached. You can save the sheet as drafts now, then attach the photo and send it later from the Timesheets page.</Notice>}
            {photo && (
              <Field id="crew-client-signed" label="The client supervisor signed this paper to approve the work for invoicing.">
                <Input id="crew-client-signed" type="checkbox" className="!w-5 !min-h-5 !p-0" checked={clientSigned} onChange={(event) => setClientSigned(event.target.checked)} />
              </Field>
            )}
            <div className="flex flex-wrap justify-end gap-2 border-t border-orac-border-default pt-4">
              <Button variant="ghost" disabled={busy} onClick={() => setStep("enter")}>Back to the sheet</Button>
              <Button loading={busy} onClick={() => save(false)}>Save as drafts</Button>
              <Button variant="primary" loading={busy} disabled={!photo} onClick={() => save(true)}>{clientSigned && photo ? "Save signed paper for review" : "Save and send to the client"}</Button>
            </div>
          </>
        )}

        {step === "saved" && result && (
          <>
            <Notice variant="success" title={result.signed ? "Signed paper saved for review" : result.sent ? "Saved and sent to the client" : "Saved as drafts"}>
              {result.count} {result.count === 1 ? "Timesheet" : "Timesheets"}, {result.hours} hours.{" "}
              {result.signed ? "The client's signature on the paper is their approval. The Supervisor reviews them next." : result.sent ? "The client acknowledges them, then the Supervisor approves them." : "Send them from Paper drafts to send, on the Timesheets page."}
            </Notice>
            <div className="flex flex-wrap justify-end gap-2">
              <Button onClick={() => { const kept = photo; reset(nextJobOnSamePaper(form), "Choose the next Job Card on this paper."); setPhoto(kept); }}>Same paper, another Job Card</Button>
              <Button variant="primary" onClick={onClose}>Done</Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
