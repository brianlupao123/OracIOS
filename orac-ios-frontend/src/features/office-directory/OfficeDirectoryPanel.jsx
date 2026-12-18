import Input from "../../components/ui/Input.jsx";
import Select from "../../components/ui/Select.jsx";
import Button from "../../components/ui/Button.jsx";
import Textarea from "../../components/ui/Textarea.jsx";
import React, { useCallback, useEffect, useState } from "react";
import { APPOINTMENT_STATUS_LABEL, asList, describeImport, importBody, isIsoDate } from "./model.js";

const btn = "min-h-11 rounded-md border border-orac-border-default px-3 py-2 text-ux-body font-medium text-orac-text-primary hover:bg-orac-surface-muted disabled:opacity-50";
const field = "min-h-11 rounded-lg border border-orac-border-default bg-orac-surface px-3 py-2 text-ux-body";

// Admin directory configuration: find, create, archive offices; add dated appointments; hand over to a successor;
// approved import with preview. Everything is server-validated; this panel only renders and submits.
export default function OfficeDirectoryPanel({ api }) {
  const [offices, setOffices] = useState([]);
  const [q, setQ] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [message, setMessage] = useState({ text: "", error: false });
  const [newOffice, setNewOffice] = useState({ name: "", code: "" });
  const [appt, setAppt] = useState({ office_id: "", staff_id: "", starts_on: "", title: "" });
  const [succ, setSucc] = useState({ id: "", staff_id: "", starts_on: "" });
  const [importRows, setImportRows] = useState("");
  const [preview, setPreview] = useState(null);

  const say = (text, error = false) => setMessage({ text, error });
  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (q) params.set("q", q);
      if (showArchived) params.set("include_archived", "1");
      const data = await api.directory(params.toString() ? `?${params}` : "");
      setOffices(asList(data?.offices));
    } catch (err) { say(err.message, true); }
  }, [api, q, showArchived]);
  useEffect(() => { load(); }, [load]);

  async function run(fn, ok) {
    try { await fn(); say(ok); await load(); } catch (err) { say(err.message, true); }
  }
  async function doPreview() {
    try {
      const rows = JSON.parse(importRows);
      const result = await api.previewImport(rows);
      setPreview({ rows, ...result }); say(describeImport(result.summary), !result.can_commit);
    } catch (err) { setPreview(null); say(err instanceof SyntaxError ? "The rows must be valid JSON." : err.message, true); }
  }

  return (
    <div className="space-y-6 pt-4" data-evidence="office-directory-panel">
      <p className="rounded-lg border border-orac-border-default bg-orac-surface-muted px-4 py-3 text-ux-body text-orac-text-primary">
        Appointments say who works for an office and when. They never change what a login account may do.
      </p>
      {message.text && <p role="status" className={`rounded-lg border px-4 py-3 text-ux-body ${message.error ? "border-orac-border-default bg-orac-surface-muted text-orac-danger-text" : "border-orac-border-default bg-orac-surface-muted text-orac-text-primary"}`}>{message.text}</p>}

      <section aria-label="Find offices" className="flex flex-wrap items-center gap-3">
        <Input aria-label="Search offices or staff" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} className={field} />
        <label className="text-ux-body"><Input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived</label>
      </section>

      <section aria-label="Add office" className="flex flex-wrap items-end gap-3">
        <Input aria-label="Office name" placeholder="Office name" value={newOffice.name} onChange={(e) => setNewOffice({ ...newOffice, name: e.target.value })} className={field} />
        <Input aria-label="Office code" placeholder="Code (optional)" value={newOffice.code} onChange={(e) => setNewOffice({ ...newOffice, code: e.target.value })} className={field} />
        <Button type="button" className={btn} onClick={() => run(async () => { await api.createOffice(newOffice); setNewOffice({ name: "", code: "" }); }, "Office added.")}>Add office</Button>
      </section>

      <section aria-label="Add appointment" className="flex flex-wrap items-end gap-3">
        <Select aria-label="Office" value={appt.office_id} onChange={(e) => setAppt({ ...appt, office_id: e.target.value })} className={field}>
          <option value="">Office…</option>
          {offices.filter((o) => o.active).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </Select>
        <Input aria-label="Staff ID" placeholder="Staff ID" value={appt.staff_id} onChange={(e) => setAppt({ ...appt, staff_id: e.target.value })} className={field} />
        <Input aria-label="Title" placeholder="Title (optional)" value={appt.title} onChange={(e) => setAppt({ ...appt, title: e.target.value })} className={field} />
        <Input aria-label="Starts on" type="date" value={appt.starts_on} onChange={(e) => setAppt({ ...appt, starts_on: e.target.value })} className={field} />
        <Button type="button" className={btn} disabled={!appt.office_id || !appt.staff_id || !isIsoDate(appt.starts_on)}
          onClick={() => run(() => api.createAppointment({ ...appt, title: appt.title || undefined }), "Appointment added.")}>Add appointment</Button>
      </section>

      <section aria-label="Offices" className="space-y-4">
        {offices.length === 0 && <p className="text-ux-body text-orac-text-primary">No offices yet. Production mappings are intentionally empty until the company supplies them.</p>}
        {offices.map((o) => (
          <div key={o.id} className="rounded-lg border border-orac-border-default bg-orac-surface p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold">{o.name}{o.code ? ` (${o.code})` : ""}{o.placeholder ? " · placeholder" : ""}{o.active ? "" : " · archived"}</h3>
              <Button type="button" className={btn} onClick={() => run(() => (o.active ? api.archiveOffice(o.id) : api.restoreOffice(o.id)), o.active ? "Office archived." : "Office restored.")}>{o.active ? "Archive" : "Restore"}</Button>
            </div>
            <ul className="mt-2 space-y-1 text-ux-body">
              {asList(o.appointments).map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-2">
                  <span>{a.name} {a.staff_id ? `(${a.staff_id})` : ""} · {a.title || "No title"} · {a.starts_on} to {a.ends_on || "open"} · {APPOINTMENT_STATUS_LABEL[a.status] || a.status}</span>
                  {a.status !== "ended" && <Button type="button" className={btn} onClick={() => setSucc({ id: a.id, staff_id: "", starts_on: "" })}>Hand over</Button>}
                  {a.status !== "ended" && <Button type="button" className={btn} onClick={() => run(() => api.archiveAppointment(a.id, {}), "Appointment ended.")}>End</Button>}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>

      {succ.id && (
        <section aria-label="Hand over appointment" className="flex flex-wrap items-end gap-3 rounded-lg border border-orac-border-default bg-orac-surface-muted p-4">
          <Input aria-label="Successor Staff ID" placeholder="Successor Staff ID" value={succ.staff_id} onChange={(e) => setSucc({ ...succ, staff_id: e.target.value })} className={field} />
          <Input aria-label="Successor starts on" type="date" value={succ.starts_on} onChange={(e) => setSucc({ ...succ, starts_on: e.target.value })} className={field} />
          <Button type="button" className={btn} disabled={!succ.staff_id || !isIsoDate(succ.starts_on)}
            onClick={() => run(async () => { await api.succeedAppointment(succ.id, { staff_id: succ.staff_id, starts_on: succ.starts_on }); setSucc({ id: "", staff_id: "", starts_on: "" }); }, "Successor appointed. The earlier appointment now ends the day before.")}>Appoint successor</Button>
          <Button type="button" className={btn} onClick={() => setSucc({ id: "", staff_id: "", starts_on: "" })}>Cancel</Button>
        </section>
      )}

      <section aria-label="Approved import" className="space-y-3">
        <h3 className="font-semibold">Approved setup import</h3>
        <Textarea aria-label="Office rows as JSON" rows={5} value={importRows} onChange={(e) => { setImportRows(e.target.value); setPreview(null); }} className={`${field} w-full font-mono`} placeholder='[{"name":"…","code":"…"}]' />
        <div className="flex gap-3">
          <Button type="button" className={btn} disabled={!importRows.trim()} onClick={doPreview}>Preview</Button>
          <Button type="button" className={btn} disabled={!preview?.can_commit}
            onClick={() => run(async () => { await api.commitImport(importBody(preview.rows, preview.token, "admin-ui")); setPreview(null); setImportRows(""); }, "Import applied.")}>Commit previewed rows</Button>
        </div>
      </section>
    </div>
  );
}
