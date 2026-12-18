import React, { useState } from "react";
import { request } from "../api/client.js";

const fieldClass = "w-full rounded border border-orac-border-default bg-orac-surface p-2";

export default function RecordClientPoForm({ quoteId, onSaved }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const file = data.get("purchase_order_file");
      if (!(file instanceof File) || !file.size || file.size > 5 * 1024 * 1024) {
        throw new Error("Choose the original purchase order, up to 5 MB.");
      }
      const documentContent = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error("The purchase order file could not be read."));
        reader.readAsDataURL(file);
      });
      await request("/quotes/" + encodeURIComponent(quoteId) + "/record-po", {
        method: "POST",
        body: JSON.stringify({
          po_reference: String(data.get("po_reference")).trim(),
          po_amount: Number(data.get("po_amount")),
          currency: "USD",
          document_content: documentContent,
          filename: file.name,
          date_received: data.get("date_received"),
          ...(data.get("po_issue_date") ? { po_issue_date: data.get("po_issue_date") } : {}),
          document_reference: String(data.get("document_reference")).trim()
        })
      });
      form.reset();
      setMessage("Purchase order recorded. Finance can now verify it.");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return <details className="mt-3 rounded border border-orac-border-default p-3">
    <summary className="cursor-pointer font-semibold text-orac-blue">Record client PO evidence</summary>
    <p className="my-2 text-sm">Use the order received from the client. Enter a reference Finance can use to find the original paper or email.</p>
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={submit}>
      <label>Client PO number<input className={fieldClass} name="po_reference" required maxLength={100} /></label>
      <label>PO amount (USD)<input className={fieldClass} name="po_amount" type="number" min="0.01" step="0.01" required /></label>
      <label>Date received<input className={fieldClass} name="date_received" type="date" required /></label>
      <label>PO issue date<input className={fieldClass} name="po_issue_date" type="date" /></label>
      <label>Original document reference<input className={fieldClass} name="document_reference" required minLength={3} maxLength={100} pattern="[A-Za-z0-9._:\-]+" title="Use letters, numbers, dots, underscores, colons or hyphens" /></label>
      <label>Original purchase order<input className={fieldClass} name="purchase_order_file" type="file" accept="application/pdf,image/png,image/jpeg" required /></label>
      <div className="flex items-end"><button type="submit" disabled={busy} className="rounded bg-orac-blue px-3 py-2 text-white disabled:opacity-50">{busy ? "Recording…" : "Record for Finance review"}</button></div>
    </form>
    {error && <p className="mt-2" role="alert">{error}</p>}
    {message && <p className="mt-2" role="status">{message} <button type="button" className="underline" onClick={onSaved}>Refresh register</button></p>}
  </details>;
}
