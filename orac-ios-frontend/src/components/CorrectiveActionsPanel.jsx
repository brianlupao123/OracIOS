import React, { useEffect, useState } from "react";
import DownloadListButton from "./DownloadListButton.jsx";
import { correctiveActions } from "../api/compliance.js";
import Button from "./ui/Button.jsx";
import Input from "./ui/Input.jsx";
import Select from "./ui/Select.jsx";

const stages = ["Open", "In_Progress", "Completed_Pending_Verification"];
const display = value => value.replaceAll("_", " ");

const ACTION_COLUMNS = [["Action", "action_number"], ["Incident", "incident_number"], ["What must be done", "action_required"], ["Responsible person", "responsible_person_name"], ["Due", "due_date"]]
  .map(([title, key]) => ({ title, value: (row) => row[key] }))
  .concat({ title: "Status", value: (row) => display(row.status) });

export default function CorrectiveActionsPanel({ incidents, user }) {
  const [rows, setRows] = useState([]);
  const [people, setPeople] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState("");
  const assign = ["Admin", "Management", "Operations", "Supervisor", "HSE & Quality"].includes(user?.role);
  useEffect(() => {
    let live = true;
    Promise.all([correctiveActions.list(), assign ? correctiveActions.assignees() : []])
      .then(([actions, staff]) => {
        if (live) { setRows(actions); setPeople(staff); }
      })
      .catch(err => { if (live) setError(err.message); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [assign, user?.id]);

  async function save(event, id) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    setBusy(true); setNotice(""); setError("");
    try {
      const saved = id ? await correctiveActions.progress(id, values) : await correctiveActions.assign(values);
      setRows(previous => [saved, ...previous.filter(row => row.id !== saved.id)]);
      setNotice(saved.action_number + (id ? " updated." : " assigned."));
      form.reset();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  return <section id="panel-actions" role="tabpanel" aria-labelledby="tab-actions" className="space-y-3 rounded-lg bg-orac-surface p-4 text-ux-body text-orac-text-primary">
    <h2 className="text-ux-title font-semibold">Corrective actions</h2>
    <p>Record the work and its evidence. Completed actions remain open for independent verification.</p>
    {assign && <details>
      <summary className="font-semibold cursor-pointer">Assign an action</summary>
      {!incidents.length ? <p>Record the incident first.</p> :
        <form onSubmit={event => save(event)} className="mt-3 grid gap-3 sm:grid-cols-2">
          <label>Incident<Select name="incident_id" required defaultValue="">
            <option value="">Choose an incident</option>
            {incidents.map(row => <option key={row.id} value={row.id}>{row.incident_number || row.id} · {row.site_location}</option>)}
          </Select></label>
          <label>Responsible person<Select name="responsible_person_id" required defaultValue="">
            <option value="">Choose a staff member</option>
            {people.map(row => <option key={row.id} value={row.id}>{row.name} · {row.role}</option>)}
          </Select></label>
          <label>Action required<Input name="action_required" required maxLength={500} /></label>
          <label>Due date<Input name="due_date" type="date" required /></label>
          <Button type="submit" disabled={busy || !people.length}>Assign action</Button>
        </form>}
    </details>}
    {busy && <p role="status">Working…</p>}
    {error && <p role="alert" className="text-orac-danger-text">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!busy && !error && !rows.length && <p>No actions in your list.</p>}
    <DownloadListButton name="corrective-actions" rows={rows} columns={ACTION_COLUMNS} />
    {rows.map(row => <details key={row.id} className="rounded-lg border border-orac-border p-3">
      <summary className="cursor-pointer"><strong>{row.action_number}</strong> · {row.incident_number} · {row.responsible_person_name} · Due {row.due_date} · {display(row.status)}</summary>
      <p className="my-3 break-words">{row.action_required}</p>
      <ol>{row.evidence.map(entry => <li key={entry.id} className="my-2 break-words">
        {entry.recorded_at.slice(0, 10)} · {entry.recorded_by_name} · {display(entry.status_recorded)} · {entry.note} {entry.evidence_reference}
      </li>)}</ol>
      <form onSubmit={event => save(event, row.id)} className="grid gap-3 sm:grid-cols-2">
        <label>Progress<Select name="status" defaultValue={row.status}>
          {stages.slice(stages.indexOf(row.status)).map(stage => <option key={stage} value={stage}>{display(stage)}</option>)}
        </Select></label>
        <label>Progress note<Input required name="note" maxLength={500} /></label>
        <label>Evidence reference<Input name="evidence_reference" maxLength={100} /></label>
        <Button type="submit" disabled={busy}>Save progress</Button>
      </form>
    </details>)}
  </section>;
}
