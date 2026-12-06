// Batch 4.2: state for choosing a Technician on Artisan Vault forms. Pure, node-tested.
// Labels show name and trade only: qualification and induction records are personal data, so the
// national ID is not put in the option text here (the Timesheet picker keeps its own label).
import { normalizeTechnicianProfiles } from "./technicianPickerLogic.js";

export function chooserStateFromResult({ data, error } = {}) {
  if (error) return error.status === 403 ? { status: "unavailable", options: [] } : { status: "failed", options: [] };
  const options = normalizeTechnicianProfiles(data).map((t) => ({ value: t.id, name: t.name, label: t.trade ? `${t.name} (${t.trade})` : t.name }));
  return options.length ? { status: "ready", options } : { status: "empty", options: [] };
}

// Picking sets ID and name together, so a record can never carry one person's ID with another's name.
export function pickTechnician(options, id) {
  const o = (options || []).find((x) => x.value === id);
  return o ? { technician_id: o.value, technician_name: o.name } : { technician_id: "", technician_name: "" };
}

export function chooserHint(status) {
  switch (status) {
    case "loading": return "Loading Technicians";
    case "unavailable": return "The Technician list is not available to your role. Type the ID and name exactly as on the Technician's record";
    case "failed": return "The Technician list could not be loaded. Type the ID and name, or try again";
    case "empty": return "No technicians available to you. Type the ID and name exactly as on the Technician's record";
    default: return "";
  }
}
