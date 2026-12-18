import Input from "../../components/ui/Input.jsx";
import Select from "../../components/ui/Select.jsx";
import Button from "../../components/ui/Button.jsx";
import { useState } from "react";

// Presentational panel. `load({ officeId, month })` is supplied by the page and must resolve to the
// report object returned by GET .../reports/monthly. Authorisation is enforced by the server.
const money = (minor, currency) => `${currency} ${(minor / 100).toFixed(2)}`;

export default function OfficeMonthlyReportPanel({ load, offices = [] }) {
  const [officeId, setOfficeId] = useState(offices[0]?.id || "");
  const [month, setMonth] = useState("");
  const [report, setReport] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function run() {
    setBusy(true); setError("");
    try { setReport(await load({ officeId, month })); }
    catch (err) { setReport(null); setError(err?.message || "The report could not be loaded."); }
    finally { setBusy(false); }
  }

  return (
    <div data-evidence="office-monthly-report" className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-ux-body">Office
          <Select className="ml-2 rounded border px-2 py-1" value={officeId} onChange={event => setOfficeId(event.target.value)}>
            {offices.map(office => <option key={office.id} value={office.id}>{office.name}</option>)}
          </Select>
        </label>
        <label className="text-ux-body">Month
          <Input className="ml-2 rounded border px-2 py-1" type="month" value={month} onChange={event => setMonth(event.target.value)} />
        </label>
        <Button type="button" disabled={busy || !officeId || !month} onClick={run} className="rounded bg-orac-accent-strong px-3 py-1.5 text-ux-body text-white disabled:opacity-50">
          {busy ? "Loading..." : "Show report"}
        </Button>
      </div>
      {error && <p role="alert" className="text-ux-body text-orac-danger-text">{error}</p>}
      {report && (
        <div className="space-y-4">
          <p className="text-ux-secondary text-orac-text-primary">Source reference {report.source_hash.slice(0, 12)} · {report.timezone}</p>
          {report.sections.map(section => (
            <section key={section.key} className="rounded-lg border border-orac-border-default bg-orac-surface p-4">
              <h3 className="font-medium">{section.label}</h3>
              <p className="text-ux-body text-orac-text-primary">{section.record_count} records by {section.date_basis}; {section.amended_count} amended; {section.reversed_count} reversed or cancelled.</p>
              <ul className="mt-2 text-ux-body">
                {Object.entries(section.by_state).map(([state, count]) => (
                  <li key={state}>{state}: {count}{Object.entries(section.amounts_by_state[state] || {}).map(([currency, minor]) => ` · ${money(minor, currency)}`).join("")}</li>
                ))}
              </ul>
            </section>
          ))}
          <ul className="text-ux-secondary text-orac-text-primary">{report.notes.map(note => <li key={note}>{note}</li>)}</ul>
        </div>
      )}
    </div>
  );
}
