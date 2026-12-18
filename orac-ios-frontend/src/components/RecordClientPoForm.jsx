import Button from "./ui/Button.jsx";
import Input from "./ui/Input.jsx";
import Field from "./ui/Field.jsx";
import React, { useId, useState } from "react";
import { request } from "../api/client.js";


export default function RecordClientPoForm({ quoteId, onSaved }) {
  const prefix = useId();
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
    <p className="my-2 text-ux-body">Use the order received from the client. Enter a reference Finance can use to find the original paper or email.</p>
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={submit}>
      <Field id={prefix + "-po_reference"} label="Client PO number"><Input id={prefix + "-po_reference"} name="po_reference" required maxLength={100} /></Field>
      <Field id={prefix + "-po_amount"} label="PO amount (USD)"><Input id={prefix + "-po_amount"} name="po_amount" type="number" min="0.01" step="0.01" required /></Field>
      <Field id={prefix + "-date_received"} label="Date received"><Input id={prefix + "-date_received"} name="date_received" type="date" required /></Field>
      <Field id={prefix + "-po_issue_date"} label="PO issue date"><Input id={prefix + "-po_issue_date"} name="po_issue_date" type="date" /></Field>
      <Field id={prefix + "-document_reference"} label="Original document reference"><Input id={prefix + "-document_reference"} name="document_reference" required minLength={3} maxLength={100} pattern="[A-Za-z0-9._:\-]+" title="Use letters, numbers, dots, underscores, colons or hyphens" /></Field>
      <Field id={prefix + "-purchase_order_file"} label="Original purchase order"><Input id={prefix + "-purchase_order_file"} name="purchase_order_file" type="file" accept="application/pdf,image/png,image/jpeg" required /></Field>
      <div className="flex items-end"><Button type="submit" disabled={busy} variant="primary">{busy ? "Recording…" : "Record for Finance review"}</Button></div>
    </form>
    {error && <p className="mt-2" role="alert">{error}</p>}
    {message && <p className="mt-2" role="status">{message} <Button type="button" variant="link" onClick={onSaved}>Refresh register</Button></p>}
  </details>;
}
