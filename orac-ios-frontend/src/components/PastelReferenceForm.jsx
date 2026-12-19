import React, { useId, useState } from "react";
import { quotes } from "../api/client.js";
import Button from "./ui/Button.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";

// Links the official Pastel quotation number (for example QU110703) to an ORAC quotation. ORAC's own number stays the
// record's reference until Finance confirms which numbering is authoritative. The server checks role, client and duplicates.
export default function PastelReferenceForm({ quote, onSaved }) {
  const id = useId();
  const [value, setValue] = useState(quote.pastel_reference || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const unchanged = value.trim().toUpperCase() === (quote.pastel_reference || "");

  async function save(next) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await quotes.linkQuoteNumber(quote.id, next);
      setNotice(next ? `Linked to Pastel ${next.trim().toUpperCase()}.` : "Pastel number removed.");
      if (!next) setValue("");
      await onSaved?.();
    } catch (err) {
      setError(err.message || "The Pastel number could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form data-evidence="quote-pastel-reference-form" className="mt-3 space-y-2 border-t border-orac-border-default pt-3"
      onSubmit={(event) => { event.preventDefault(); if (value.trim()) save(value.trim()); }}>
      <Field id={`${id}-qu`} label="Pastel quotation number" hint={`Optional. ORAC keeps ${quote.quote_number || "its own number"} as well.`} error={error}>
        <Input id={`${id}-qu`} value={value} maxLength={40} autoComplete="off" placeholder="QU110703" onChange={(event) => setValue(event.target.value)} />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" loading={busy} disabled={busy || !value.trim() || unchanged}>{quote.pastel_reference ? "Change" : "Link"}</Button>
        {quote.pastel_reference && <Button size="sm" variant="danger" disabled={busy} onClick={() => save(null)}>Remove</Button>}
      </div>
      {notice && <p role="status" className="text-ux-secondary text-orac-success-text">{notice}</p>}
    </form>
  );
}
