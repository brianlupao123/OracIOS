import React from "react";
import SearchableSelect from "./SearchableSelect.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";
import Button from "./ui/Button.jsx";
import { chooserHint, pickTechnician } from "../lib/technicianChooserModel.js";

// Batch 4.2: one control for the Artisan Vault forms. With the list: a searchable picker that fills
// ID and name together (no separate name to mistype). Without it (role not allowed, failure, none):
// the typed ID and name stay, with a plain reason; "Try again" reloads the list and keeps the form.
export default function TechnicianChooser({ idField, nameField, value, onChange, chooser, onRetry, withName = true }) {
  const { status = "loading", options = [] } = chooser || {};
  if (status === "ready") {
    const chosen = options.find((o) => o.value === value.technician_id);
    return (
      <Field id={idField} label="Technician" required hint={chosen ? `Recorded as ${chosen.name}` : "Search by name or trade"}>
        <SearchableSelect id={idField} ariaLabel="Technician" options={options} value={value.technician_id}
          onChange={(id) => onChange(pickTechnician(options, id))} placeholder="Choose a Technician..." />
      </Field>
    );
  }
  return (
    <div className="space-y-3">
      <Field id={idField} label="Technician ID" required hint={chooserHint(status)}>
        <Input id={idField} value={value.technician_id} autoComplete="off"
          onChange={(e) => onChange({ ...value, technician_id: e.target.value })} />
      </Field>
      {withName && (
        <Field id={nameField} label="Technician Name" required>
          <Input id={nameField} value={value.technician_name} autoComplete="off"
            onChange={(e) => onChange({ ...value, technician_name: e.target.value })} />
        </Field>
      )}
      {status === "failed" && <Button size="sm" variant="secondary" onClick={onRetry}>Try again</Button>}
    </div>
  );
}
