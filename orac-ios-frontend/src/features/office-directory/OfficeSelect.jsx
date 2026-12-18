import Select from "../../components/ui/Select.jsx";
import React, { useEffect, useState } from "react";
import { officesForRole } from "./model.js";

// Optional "Route to office" choice for the existing request form. Empty = the current role-scoped flow.
export default function OfficeSelect({ api, recipientRole, value, onChange }) {
  const [offices, setOffices] = useState([]);
  useEffect(() => {
    let live = true;
    api.routingOffices().then((rows) => { if (live) setOffices(Array.isArray(rows) ? rows : []); }).catch(() => { if (live) setOffices([]); });
    return () => { live = false; };
  }, [api]);
  const options = officesForRole(offices, recipientRole);
  if (options.length === 0) return null;
  return (
    <label className="block text-ux-body font-medium text-orac-text-primary">
      Route to office (optional)
      <Select value={value || ""} onChange={(e) => onChange(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-orac-border-default bg-orac-surface px-3 py-2 text-ux-body">
        <option value="">Whole team (no office)</option>
        {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </Select>
    </label>
  );
}
