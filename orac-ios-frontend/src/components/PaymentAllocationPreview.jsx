import React, { useState } from "react";
import { invoices } from "../api/client.js";
import { planAllocation } from "../lib/paymentAllocation.js";
import Input from "./ui/Input.jsx";
import Select from "./ui/Select.jsx";
import Button from "./ui/Button.jsx";

export default function PaymentAllocationPreview({ invoiceList, clientName }) {
  const [selection, setSelection] = useState("");
  const [snapshot, setSnapshot] = useState(null);
  const [amount, setAmount] = useState("");
  const [amounts, setAmounts] = useState({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const groups = new Map();
  for (const invoice of invoiceList) {
    if (!invoice.client_id || !invoice.id || invoice.currency !== "USD"
      || ["void", "voided", "cancelled", "draft"].includes(invoice.status)) continue;
    const key = JSON.stringify([invoice.client_id, invoice.currency]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(invoice);
  }
  // Invalidate the preview when a receipt or credit changes the parent list.
  const rows = snapshot?.source === invoiceList ? snapshot.rows : null;
  async function load() {
    const group = groups.get(selection);
    if (!group || busy) return;
    setError("");
    setBusy(true);
    setSnapshot(null);
    setAmounts({});
    try {
      const open = [];
      for (const invoice of group) {
        const data = await invoices.settlement(invoice.id);
        const due = data?.settlement?.outstanding_amount;
        if (data?.invoice_id !== invoice.id || !Number.isFinite(due) || due < 0
          || (data.settlement.currency && data.settlement.currency !== invoice.currency)) {
          throw Error("Balances could not be verified. Refresh your invoices and try again.");
        }
        if (due > 0) open.push({ ...invoice, outstanding: due });
      }
      setSnapshot({ source: invoiceList, rows: open });
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  let plan;
  let problem;
  if (rows?.length && amount) {
    try { plan = planAllocation(amount, rows, amounts); }
    catch (err) { problem = err.message; }
  }
  const money = value => rows[0].currency + " " + value.toFixed(2);
  return <details className="my-3 rounded-lg border border-orac-border p-3">
    <summary className="cursor-pointer font-semibold">Preview a payment across invoices</summary>
    <p className="my-2 text-ux-body">Planning only. This does not record a receipt or hold a credit. Only invoices with a known customer and a verified USD balance can be included.</p>
    <div className="flex flex-wrap items-end gap-3">
      <label>Customer and currency
        <Select disabled={busy} value={groups.has(selection) ? selection : ""} onChange={e => {
          setSelection(e.target.value); setSnapshot(null); setAmount(""); setAmounts({}); setError("");
        }}>
          <option value="">Choose a customer</option>
          {[...groups].map(([key, [invoice]]) => <option key={key} value={key}>
            {clientName(invoice.client_id)} · {invoice.currency}
          </option>)}
        </Select>
      </label>
      <Button variant="secondary" disabled={busy || !groups.has(selection)} onClick={load}>
        {busy ? "Checking balances…" : "Check balances"}
      </Button>
    </div>
    {error && <p role="alert">{error}</p>}
    {rows?.length === 0 && <p role="status">No outstanding invoices in this group.</p>}
    {rows?.length > 0 && <div className="mt-3 space-y-3">
      <label className="block">Payment received ({rows[0].currency})
        <Input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} />
      </label>
      {problem && <p role="alert">{problem}</p>}
      {plan && <p role="status" className="font-semibold">Applied {money(plan.applied)} · Unallocated {money(plan.unallocated)}</p>}
      {rows.map((row, index) => <div key={row.id} className="flex flex-wrap items-end gap-3">
        <label>Apply to {row.invoice_number} · Due {money(row.outstanding)}
          <Input inputMode="decimal" value={amounts[row.id] ?? ""} placeholder="0.00"
            onChange={e => setAmounts({ ...amounts, [row.id]: e.target.value })} />
        </label>
        {plan && <p>Balance {money(plan.rows[index].balance)}</p>}
      </div>)}
    </div>}
  </details>;
}
