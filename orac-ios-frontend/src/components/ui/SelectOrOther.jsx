import React, { useState } from "react";
import Input from "./Input.jsx";
import Select from "./Select.jsx";

const OTHER = "__other__";

// A dropdown for lists of real things (units, trades, vehicle types) that can never be complete. Choosing "Other"
// opens a box to type the answer. Do not use it for statuses, roles or approvals: those must stay fixed.
// The value is always the final text, whether it was chosen or typed.
export default function SelectOrOther({
  id, value, onChange, options, placeholder = "Choose…", otherLabel = "Other (type it)", otherPlaceholder = "Type it here", ariaLabel, maxLength = 80, disabled = false, required = false
}) {
  const list = options.map((option) => (typeof option === "string" ? { value: option, label: option } : option));
  const listed = list.some((option) => option.value === value);
  const [typing, setTyping] = useState(false);
  const other = typing || Boolean(value && !listed);
  return (
    <div className="space-y-2">
      <Select id={id} aria-label={ariaLabel} value={other ? OTHER : value || ""} disabled={disabled} required={required} onChange={(event) => {
        const next = event.target.value;
        setTyping(next === OTHER);
        onChange(next === OTHER ? "" : next);
      }}>
        <option value="">{placeholder}</option>
        {list.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        <option value={OTHER}>{otherLabel}</option>
      </Select>
      {other && (
        <Input id={id ? `${id}-other` : undefined} aria-label={`${ariaLabel || otherLabel}: details`} value={value || ""} maxLength={maxLength} placeholder={otherPlaceholder}
          disabled={disabled} required={required} onChange={(event) => { setTyping(true); onChange(event.target.value); }} />
      )}
    </div>
  );
}
