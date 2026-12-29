import React, { useState } from "react";
import Button from "./ui/Button.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";
import Select from "./ui/Select.jsx";
import { rateBooks } from "../api/client.js";
import { PRICE_LIST_TEMPLATE } from "../priceListModel.js";
import { formatUSD } from "../quoteModel.js";

const EMPTY = { book_code: "PRICE-LIST", title: "", effective_from: "", client_id: "" };
const SHOWN = 8;

// Finance or Admin loads a whole selling price list from a CSV file. It is saved as a draft: a different person must
// review it before Sales can use the prices.
export default function PriceListImport({ clients = [], onSaved }) {
  const [form, setForm] = useState({ ...EMPTY, effective_from: new Date().toISOString().slice(0, 10) });
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }));

  async function readFile(event) {
    const file = event.target.files?.[0];
    event.target.value = ""; // the same corrected file can be chosen again
    setPreview(null); setError("");
    if (!file) return;
    setFileName(file.name);
    setBusy(true);
    try {
      setPreview(await rateBooks.previewPriceList(await file.text()));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function save(event) {
    event.preventDefault();
    if (busy || !preview?.entries.length) return;
    setBusy(true); setError("");
    try {
      const saved = await rateBooks.createDraft({
        book_code: form.book_code, book_kind: "commercial_selling", title: form.title.trim() || `Price list from ${fileName}`,
        scope: form.client_id ? "client" : "default", ...(form.client_id ? { client_id: form.client_id } : {}),
        currency: "USD", effective_from: form.effective_from, entries: preview.entries
      });
      setPreview(null); setFileName("");
      onSaved?.(`${saved.book_code} version ${saved.version_number} was saved as a draft with ${saved.entries.length} items. A different Finance or Admin person must review it before Sales can use it.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function downloadTemplate() {
    const url = URL.createObjectURL(new Blob([PRICE_LIST_TEMPLATE], { type: "text/csv" }));
    const link = Object.assign(document.createElement("a"), { href: url, download: "orac-price-list-template.csv" });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const problems = preview?.problems || [];
  return (
    <form onSubmit={save} aria-labelledby="price-list-import-heading" className="mt-4 space-y-4 rounded-xl border border-orac-border bg-orac-surface-muted p-4">
      <div>
        <h3 id="price-list-import-heading" className="text-ux-body font-semibold text-orac-text-primary">Import a selling price list</h3>
        <p className="mt-1 text-ux-secondary text-orac-text-secondary">
          Export the items from Pastel or Excel as CSV, with an item code, description, unit and price before VAT. Never use a cost price.
          Quotations already made keep the price they were given.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field id="pl-code" label="Price list code" required hint="Use the same code to replace a list.">
          <Input id="pl-code" value={form.book_code} onChange={set("book_code")} required minLength={3} />
        </Field>
        <Field id="pl-title" label="Name">
          <Input id="pl-title" value={form.title} onChange={set("title")} placeholder="e.g. Pastel prices, January 2027" />
        </Field>
        <Field id="pl-from" label="Use from" required>
          <Input id="pl-from" type="date" value={form.effective_from} onChange={set("effective_from")} required />
        </Field>
        <Field id="pl-client" label="For">
          <Select id="pl-client" value={form.client_id} onChange={set("client_id")}>
            <option value="">All clients</option>
            {clients.map((client) => <option key={client.id} value={client.id}>Only {client.name}</option>)}
          </Select>
        </Field>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <Field id="pl-file" label="CSV file">
          <Input id="pl-file" type="file" accept=".csv,text/csv" onChange={readFile} disabled={busy} />
        </Field>
        <Button type="button" variant="secondary" size="sm" onClick={downloadTemplate}>Download a blank template</Button>
      </div>
      {busy && <p role="status" className="text-ux-body text-orac-text-secondary">Working…</p>}
      {error && <p role="alert" className="rounded-lg border border-orac-danger-border bg-orac-danger-bg px-4 py-2.5 text-ux-body text-orac-danger-text">{error}</p>}

      {preview && (
        <div className="space-y-3">
          <p role="status" className="text-ux-body font-semibold text-orac-text-primary">
            {fileName}: {preview.entries.length} of {preview.total_rows} items are ready{problems.length ? `, ${problems.length} need attention` : ""}.
          </p>
          {preview.entries.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-ux-secondary">
                <thead><tr>{["Item code", "Description", "Unit", "Price before VAT"].map((name) => <th key={name} scope="col" className="px-2 py-1 font-semibold">{name}</th>)}</tr></thead>
                <tbody>
                  {preview.entries.slice(0, SHOWN).map((entry) => (
                    <tr key={entry.item_key} className="border-t border-orac-border-default">
                      <td className="px-2 py-1">{entry.item_key}</td><td className="px-2 py-1">{entry.description}</td>
                      <td className="px-2 py-1">{entry.unit_of_measure}</td><td className="px-2 py-1">{formatUSD(entry.unit_rate_cents / 100)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {preview.entries.length > SHOWN && <p className="px-2 py-1 text-ux-secondary text-orac-text-secondary">and {preview.entries.length - SHOWN} more</p>}
            </div>
          )}
          {preview.ignored_columns.length > 0 && <p className="text-ux-secondary text-orac-text-secondary">Not used: {preview.ignored_columns.join(", ")}.</p>}
          {problems.length > 0 && (
            <div className="rounded-lg border border-orac-warning-border bg-orac-warning-bg p-3 text-ux-body text-orac-warning-text">
              <p className="font-semibold">These rows will not be imported:</p>
              <ul className="mt-1 max-h-48 list-disc overflow-y-auto pl-5">{problems.map((problem) => <li key={problem.line}>{problem.message}{problem.code ? ` (${problem.code})` : ""}</li>)}</ul>
              <p className="mt-2">Correct the file and choose it again, or save without these rows.</p>
            </div>
          )}
          <Button type="submit" variant="primary" disabled={busy || !preview.entries.length}>
            Save {preview.entries.length} items as a draft{problems.length ? ` and leave out ${problems.length}` : ""}
          </Button>
        </div>
      )}
    </form>
  );
}
