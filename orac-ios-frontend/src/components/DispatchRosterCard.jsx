import React, { useEffect, useId, useState } from "react";
import { dispatch } from "../api/client.js";
import { ErrorBanner } from "./PageStates.jsx";
import Button from "./ui/Button.jsx";
import Field from "./ui/Field.jsx";
import Select from "./ui/Select.jsx";

export default function DispatchRosterCard({ dispatchId }) {
  const titleId = useId();
  const fieldId = useId();
  const [technicians, setTechnicians] = useState(null);
  const [selection, setSelection] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    dispatch.roster(dispatchId).then(({ technicians }) => {
      if (active) setTechnicians(technicians || []);
    }).catch((error) => {
      if (active) setLoadError(error.message || "The dispatch roster could not be loaded.");
    });
    return () => { active = false; };
  }, [dispatchId, attempt]);

  const assigned = (technicians || []).filter((person) => person.on_roster);
  const available = (technicians || []).filter((person) => !person.on_roster);
  const selected = available.find((person) => person.id === selection);

  async function assign(event) {
    event.preventDefault();
    if (!selected || saving) return;
    setSaving(true);
    setSaveError("");
    setNotice("");
    try {
      await dispatch.assignTechnician(dispatchId, selected.id);
      setTechnicians((current) => current.map((person) =>
        person.id === selected.id ? { ...person, on_roster: true } : person
      ));
      setSelection("");
      setNotice(`${selected.name || "Technician"} added to the roster.`);
    } catch (error) {
      setSaveError(error.message || "The Technician could not be assigned.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby={titleId} className="space-y-3 border-y border-orac-border-default bg-orac-canvas px-5 py-5">
      <h2 id={titleId} className="text-ux-h3 font-semibold text-orac-text-primary">Technician roster</h2>
      {loadError && <>
        <ErrorBanner message={loadError} />
        <Button type="button" variant="secondary" onClick={() => {
          setLoadError("");
          setAttempt((value) => value + 1);
        }}>Retry roster</Button>
      </>}
      {!technicians && !loadError && <p role="status">Loading roster…</p>}
      {technicians && <>
        <p className="text-ux-body text-orac-text-primary">
          {assigned.length ? `Assigned team · ${assigned.map((person) => person.name || person.id).join(", ")}` : "No active Technicians on this roster."}
        </p>
        {available.length ? (
          <form onSubmit={assign} className="max-w-lg space-y-3">
            <Field id={fieldId} label="Active Technician" required>
              <Select id={fieldId} value={selection} onChange={(event) => setSelection(event.target.value)} disabled={saving} required>
                <option value="">Choose a Technician</option>
                {available.map((person) => (
                  <option key={person.id} value={person.id}>{person.name || person.id}{person.trade ? ` (${person.trade})` : ""}</option>
                ))}
              </Select>
            </Field>
            <Button type="submit" variant="primary" loading={saving} disabled={!selected || saving}>Add to roster</Button>
          </form>
        ) : <p className="text-ux-secondary text-orac-text-muted">No additional active Technicians available.</p>}
        {saveError && <ErrorBanner message={saveError} />}
        {notice && <p role="status" className="text-ux-body text-orac-text-primary">{notice}</p>}
      </>}
    </section>
  );
}
