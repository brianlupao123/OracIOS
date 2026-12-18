import Input from "../../components/ui/Input.jsx";
import Select from "../../components/ui/Select.jsx";
import Button from "../../components/ui/Button.jsx";
import React, { useCallback, useEffect, useState } from "react";
import { asList, isIsoDate } from "./model.js";

const btn = "min-h-11 rounded-md border border-orac-border-default px-3 py-2 text-ux-body font-medium text-orac-text-primary hover:bg-orac-surface-muted disabled:opacity-50";
const field = "min-h-11 rounded-lg border border-orac-border-default bg-orac-surface px-3 py-2 text-ux-body";
const STATUSES = ["active", "on_leave", "suspended", "ended"];

// Scoped HR employment records. Rendered only for HR/Admin (the server enforces it); personal values never appear in open lists.
export default function HrEmploymentPanel({ api }) {
  const [rows, setRows] = useState([]);
  const [msg, setMsg] = useState({ text: "", error: false });
  const [form, setForm] = useState({ staff_id: "", starts_on: "", ends_on: "", status: "active", employment_type: "", hr_note: "" });
  const load = useCallback(async () => {
    try { setRows(asList(await api.employment())); } catch (err) { setMsg({ text: err.message, error: true }); }
  }, [api]);
  useEffect(() => { load(); }, [load]);
  const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== ""));
  async function save() {
    try { await api.createEmployment(clean(form)); setMsg({ text: "Employment record added.", error: false }); await load(); }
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
      <div className="flex flex-wrap items-end gap-3">
        <Input aria-label="Staff ID" placeholder="Staff ID" value={form.staff_id} onChange={(e) => setForm({ ...form, staff_id: e.target.value })} className={field} />
        <Input aria-label="Starts on" type="date" value={form.starts_on} onChange={(e) => setForm({ ...form, starts_on: e.target.value })} className={field} />
        <Input aria-label="Ends on" type="date" value={form.ends_on} onChange={(e) => setForm({ ...form, ends_on: e.target.value })} className={field} />
        <Select aria-label="Status" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })} className={field}>{STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}</Select>
        <Select aria-label="Employment type" value={form.employment_type} onChange={(e) => setForm({ ...form, employment_type: e.target.value })} className={field}><option value="">Type…</option><option value="permanent">permanent</option><option value="contractor">contractor</option></Select>
        <Input aria-label="HR note" placeholder="HR note (private)" value={form.hr_note} onChange={(e) => setForm({ ...form, hr_note: e.target.value })} className={field} />
        <Button type="button" className={btn} disabled={!form.staff_id || !isIsoDate(form.starts_on)} onClick={save}>Add record</Button>
      </div>
      <ul className="space-y-2 text-ux-body">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-orac-border-default bg-orac-surface p-3">
            <span>{r.name} ({r.staff_id}) · {r.starts_on} to {r.ends_on || "open"} · {r.status}{r.employment_type ? ` · ${r.employment_type}` : ""}</span>
            <Select aria-label={`Status for ${r.name}`} value={r.status} onChange={(e) => setStatus(r, e.target.value)} className={field}>{STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}</Select>
          </li>
        ))}
      </ul>
    </div>
  );
}
