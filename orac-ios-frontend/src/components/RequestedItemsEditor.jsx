import React from "react";
import Button from "./ui/Button.jsx";
import Input from "./ui/Input.jsx";
import SelectOrOther from "./ui/SelectOrOther.jsx";
import { CANONICAL_UNITS_OF_MEASURE } from "../quoteModel.js";
import { EMPTY_REQUESTED_ITEM, REQUESTED_ITEM_LIMITS } from "../serviceRequestModel.js";

// The items a client wants priced. Each row becomes one line of the Sales draft quotation.
export default function RequestedItemsEditor({ items, onChange, disabled = false }) {
  const update = (index, key, value) => onChange(items.map((item, i) => (i === index ? { ...item, [key]: value } : item)));
  return (
    <fieldset disabled={disabled} className="space-y-3">
      <legend className="mb-1 text-ux-label text-orac-text-primary">Items to quote (optional)</legend>
      <p className="text-ux-secondary text-orac-text-secondary">List each part, service, machine or type of worker you need, one per row.</p>
      {items.map((item, index) => (
        <div key={index} className="space-y-2 rounded-lg border border-orac-border-default p-3">
          <Input aria-label={`Item ${index + 1}: what you need`} placeholder="e.g. Conveyor idler 127 mm" value={item.description} maxLength={REQUESTED_ITEM_LIMITS.description} onChange={(event) => update(index, "description", event.target.value)} />
          <div className="grid grid-cols-2 items-start gap-2">
            <Input aria-label={`Item ${index + 1}: how many`} type="number" min="0" step="any" placeholder="How many" value={item.quantity} onChange={(event) => update(index, "quantity", event.target.value)} />
            <SelectOrOther ariaLabel={`Item ${index + 1}: unit`} placeholder="Unit" value={item.unit} options={CANONICAL_UNITS_OF_MEASURE} maxLength={REQUESTED_ITEM_LIMITS.unit} disabled={disabled} onChange={(value) => update(index, "unit", value)} />
          </div>
          <Button type="button" variant="link" size="sm" onClick={() => onChange(items.filter((_, i) => i !== index))}>Remove item {index + 1}</Button>
        </div>
      ))}
      {items.length < REQUESTED_ITEM_LIMITS.count && (
        <Button type="button" variant="secondary" size="sm" onClick={() => onChange([...items, { ...EMPTY_REQUESTED_ITEM }])}>Add an item</Button>
      )}
    </fieldset>
  );
}
