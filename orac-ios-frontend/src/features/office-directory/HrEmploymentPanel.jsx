import Field from "../../components/ui/Field.jsx";
import Input from "../../components/ui/Input.jsx";
import Select from "../../components/ui/Select.jsx";
import Button from "../../components/ui/Button.jsx";
import RegisterSearch from "../../components/RegisterSearch.jsx";
import { searchRegister } from "../../lib/registerSearch.js";
import React, { useCallback, useEffect, useState } from "react";
import { asList, isIsoDate } from "./model.js";

const field = "min-h-11 rounded-lg border border-orac-border-default bg-orac-surface px-3 py-2 text-ux-body";
const STATUSES = ["active", "on_leave", "suspended", "ended"];
// The same details as the list below. Private HR notes stay out of the file.
const STAFF_COLUMNS = [["Staff ID", "staff_id"], ["Name", "name"], ["Start date", "starts_on"], ["End date", "ends_on"], ["Status", "status"], ["Employment type", "employment_type"]]
  .map(([title, key]) => ({ title, value: (row) => row[key] }));

// Scoped HR employment records. Rendered only for HR/Admin (the server enforces it); personal values never appear in open lists.
export default function HrEmploymentPanel({ api }) {
  const [rows, setRows] = useState([]);
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const visibleRows = searchRegister(rows, STAFF_COLUMNS, query);
  const [msg, setMsg] = useState({ text: "", error: false });
  const [form, setForm] = useState({ staff_id: "", starts_on: "", ends_on: "", status: "active", employment_type: "", hr_note: "" });
  const load = useCallback(async () => {
    try { setLoaded(false);
      const records = await api.employment();
      if (!Array.isArray(records)) throw new Error("Employment records unavailable. Please retry.");
      setRows(asList(records));
      setLoaded(true);
      if (api.unnumbered) setPeople(await api.unnumbered()); } catch (err) { setMsg({ text: err.message, error: true }); }
  }, [api]);
  useEffect(() => { load(); }, [load]);
  const canAdd = Boolean(form.staff_id || form.user_id) && isIsoDate(form.starts_on);
  const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== ""));
  async function save() {
    try { const record = await api.createEmployment(clean(form));
      setForm({staff_id:"", user_id:"", starts_on:"", ends_on:"", status:"active", employment_type:"", hr_note:""});
      setMsg({ text: "Employment record added." + (record?.staff_id ? " Staff ID " + record.staff_id + ". Admin issues the card." : ""), error: false }); await load(); }
    catch (err) { setMsg({ text: err.message, error: true }); }
  }
  async function setStatus(row, status) {
    const body = status === "ended" ? { status, ends_on: new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Harare" }) } : { status };
    try { await api.updateEmployment(row.id, body); await load(); } catch (err) { setMsg({ text: err.message, error: true }); }
  }
  return (
    <div className="space-y-4" data-evidence="hr-employment-panel">
      <p className="rounded-lg border border-orac-border-default bg-orac-surface-muted px-4 py-3 text-ux-body text-orac-text-primary">Employment records are private to HR and Admin. Ending or suspending one removes office access without changing appointment history.</p>
      {msg.text && <p role="status" className={`rounded-lg border px-4 py-3 text-ux-body ${msg.error ? "border-orac-border-default bg-orac-surface-muted text-orac-danger-text" : "border-orac-border-default bg-orac-surface-muted text-orac-text-primary"}`}>{msg.text}</p>}
      {/* Layout only: one column on phones, two on tablets, three on wide screens, kept to a readable width.
          The fields, values, request and the rule that enables Add record are unchanged. */}
      <div className="max-w-4xl space-y-4">
        <fieldset className="space-y-3">
          <legend className="mb-1 text-ux-label font-semibold text-orac-text-primary">Who and when</legend>
          {people.length > 0 && <Field id="hr-new-staff" label="Employee without a Staff ID">
            <Select id="hr-new-staff" value={form.user_id || ""} onChange={e=>setForm({...form, user_id:e.target.value,staff_id:""})}>
              <option value="">Use an existing Staff ID</option>
              {people.map(person=><option key={person.id} value={person.id}>{person.name} · {person.role}</option>)}
            </Select>
          </Field>}
          {/* Each field has a visible label: two unlabelled date boxes cannot be told apart. */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field id="hr-employment-staff-id" label="Staff ID"><Input id="hr-employment-staff-id" disabled={Boolean(form.user_id)} value={form.staff_id} onChange={(e) => setForm({ ...form, staff_id: e.target.value })} /></Field>
            <Field id="hr-employment-starts-on" label="Start date"><Input id="hr-employment-starts-on" type="date" value={form.starts_on} onChange={(e) => setForm({ ...form, starts_on: e.target.value })} /></Field>
            <Field id="hr-employment-ends-on" label="End date (if known)"><Input id="hr-employment-ends-on" type="date" value={form.ends_on} onChange={(e) => setForm({ ...form, ends_on: e.target.value })} /></Field>
          </div>
        </fieldset>
        <fieldset className="space-y-3">
          <legend className="mb-1 text-ux-label font-semibold text-orac-text-primary">Employment</legend>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field id="hr-employment-status" label="Status"><Select id="hr-employment-status" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>{STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}</Select></Field>
            <Field id="hr-employment-type" label="Employment type"><Select id="hr-employment-type" value={form.employment_type} onChange={(e) => setForm({ ...form, employment_type: e.target.value })}><option value="">Choose…</option><option value="permanent">permanent</option><option value="contractor">contractor</option></Select></Field>
            <div className="sm:col-span-2 lg:col-span-3"><Field id="hr-employment-note" label="HR note (private)"><Input id="hr-employment-note" value={form.hr_note} onChange={(e) => setForm({ ...form, hr_note: e.target.value })} /></Field></div>
          </div>
        </fieldset>
        <div className="flex flex-wrap items-center gap-3 border-t border-orac-border-default pt-4">
          <Button type="button" variant="primary" disabled={!canAdd} aria-describedby={canAdd ? undefined : "hr-employment-add-hint"} onClick={save}>Add record</Button>
          {!canAdd && <p id="hr-employment-add-hint" className="text-ux-secondary text-orac-text-muted">Enter a Staff ID and a start date to add the record.</p>}
        </div>
      </div>
      {!loaded && msg.error && <Button type="button" variant="secondary" onClick={load}>Retry employment records</Button>}
      {loaded && <RegisterSearch name="staff" query={query} onChange={setQuery} rows={visibleRows} total={rows.length} columns={STAFF_COLUMNS} />}
      <ul className="space-y-2 text-ux-body">
        {loaded && visibleRows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-orac-border-default bg-orac-surface p-3">
            <span>{r.name} ({r.staff_id}) · {r.starts_on} to {r.ends_on || "open"} · {r.status}{r.employment_type ? ` · ${r.employment_type}` : ""}</span>
            <Select aria-label={`Status for ${r.name}`} value={r.status} onChange={(e) => setStatus(r, e.target.value)} className={field}>{STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}</Select>
          </li>
        ))}
      </ul>
    </div>
  );
}
