import React, { useEffect, useId, useState } from "react";
import { dispatch } from "../api/client.js";
import { assignAndCheckRoster, checkRosterAssignment, readRoster } from "../dispatchRoster.js";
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
  const [pendingCheck, setPendingCheck] = useState(null);

  useEffect(() => {
    let active = true;
    readRoster(dispatch, dispatchId).then((technicians) => {
      if (active) setTechnicians(technicians);
    }).catch((error) => {
      if (active) setLoadError(error.message || "The dispatch roster could not be loaded.");
    });
    return () => { active = false; };
  }, [dispatchId, attempt]);

  const assigned = (technicians || []).filter((person) => person.on_roster);
  const available = (technicians || []).filter((person) => !person.on_roster);
  const selected = available.find((person) => person.id === selection);

  async function updateRoster(technician, previousCheck = null) {
    if (!technician || saving) return;
    setSaving(true);
    setSaveError("");
    setNotice("");
    try {
      const result = previousCheck
        ? await checkRosterAssignment(dispatch, dispatchId, technician.id)
        : await assignAndCheckRoster(dispatch, dispatchId, technician.id);
      const writeError = previousCheck?.writeError ?? result.writeError;
      if (!result.technicians) {
        setPendingCheck({ technician, writeError });
        setSaveError("Could not confirm the assignment. Check the roster again before trying to add this Technician.");
        return;
      }

      setTechnicians(result.technicians);
      setPendingCheck(null);
      if (result.assigned) {
        setSelection("");
        setNotice(`${technician.name || "Technician"} is on the roster.`);
      } else {
        setSaveError(writeError || "The Technician is still unassigned. Review the roster before trying again.");
      }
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
          <form onSubmit={(event) => {
            event.preventDefault();
            if (!pendingCheck) void updateRoster(selected);
          }} className="max-w-lg space-y-3">
            <Field id={fieldId} label="Active Technician" required>
              <Select id={fieldId} value={selection} onChange={(event) => setSelection(event.target.value)} disabled={saving || Boolean(pendingCheck)} required>
                <option value="">Choose a Technician</option>
                {available.map((person) => (
                  <option key={person.id} value={person.id}>{person.name || person.id}{person.trade ? ` (${person.trade})` : ""}</option>
                ))}
              </Select>
            </Field>
            <Button type="submit" variant="primary" loading={saving && !pendingCheck} disabled={!selected || saving || Boolean(pendingCheck)}>Add to roster</Button>
          </form>
        ) : <p className="text-ux-secondary text-orac-text-muted">No additional active Technicians available.</p>}
        {saveError && <ErrorBanner message={saveError} />}
        {pendingCheck && (
          <Button type="button" variant="secondary" loading={saving} disabled={saving} onClick={() => {
            void updateRoster(pendingCheck.technician, pendingCheck);
          }}>Check roster again</Button>
        )}
        {notice && <p role="status" className="text-ux-body text-orac-text-primary">{notice}</p>}
      </>}
    </section>
  );
}
