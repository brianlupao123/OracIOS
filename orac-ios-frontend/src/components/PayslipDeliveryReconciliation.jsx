import React, { useEffect, useState } from "react";
import { documents } from "../api/client.js";
import Button from "./ui/Button.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";
import Select from "./ui/Select.jsx";
import Notice from "./ui/Notice.jsx";

const labels = {
  reserved: "Reserved",
  held: "On hold",
  provider_accepted: "Accepted by mail provider",
  receipt_confirmed: "Inbox receipt recorded",
  provider_not_accepted: "Provider confirmed no acceptance"
};

function ReconcileForm({ attempt, onSaved }) {
  const [outcome, setOutcome] = useState("");
  const [reference, setReference] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const valid = /^[A-Za-z0-9._:/-]{3,120}$/.test(reference.trim());
  const id = "payslip-outcome-" + attempt.id;
  const referenceId = "payslip-evidence-" + attempt.id;

  async function submit(event) {
    event.preventDefault();
    if (!outcome || !valid || pending) return;
    setPending(true);
    setError("");
    try {
      onSaved(await documents.reconcilePayslipDelivery(attempt.id, outcome, reference.trim()));
    } catch (err) {
      setError(err.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="space-y-2" onSubmit={submit}>
      {error && <Notice variant="error">{error}</Notice>}
      <div className="flex flex-wrap items-end gap-2">
        <Field id={id} label="Confirmed outcome">
          <Select id={id} value={outcome} onChange={(event) => setOutcome(event.target.value)}>
            <option value="">Choose outcome</option>
            {attempt.allowed_outcomes.map((item) => <option key={item} value={item}>{labels[item]}</option>)}
          </Select>
        </Field>
        <Field id={referenceId} label="Evidence reference">
          <Input id={referenceId} maxLength={120} value={reference} onChange={(event) => setReference(event.target.value)} />
        </Field>
        <Button type="submit" loading={pending} disabled={!outcome || !valid}>Record outcome</Button>
      </div>
    </form>
  );
}

export default function PayslipDeliveryReconciliation() {
  const [attempts, setAttempts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    documents.listPayslipDeliveries()
      .then((items) => { if (active) setAttempts(items); })
      .catch((err) => { if (active) setError(err.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [version]);

  return (
    <section aria-labelledby="payslip-delivery-review" className="space-y-3 rounded-lg border border-orac-border-default p-4 text-ux-body">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="payslip-delivery-review" className="text-ux-label">Payslip delivery reconciliation</h2>
        <Button size="sm" disabled={loading} onClick={() => setVersion((value) => value + 1)}>Refresh attempts</Button>
      </div>
      {(loading && !attempts.length) && <p role="status">Loading delivery attempts…</p>}
      {error && <Notice variant="error">{error}</Notice>}
      {!loading && !error && attempts.length === 0 && <p>No delivery attempts recorded.</p>}
      {attempts.length > 0 && (
        <>
          <p>Use the Message-ID to check provider or inbox evidence. Record no acceptance only when the provider confirms it.</p>
          <ul className="space-y-3">
            {attempts.map((attempt) => (
              <li key={attempt.id} className="space-y-2 rounded-lg border border-orac-border-default p-3">
                <p className="font-semibold">{attempt.payroll_reference || "Payslip"} · {labels[attempt.status] || attempt.status}</p>
                <p className="text-orac-text-muted">{new Date(attempt.requested_at).toLocaleString()}</p>
                {attempt.message_id && <p className="break-all">Message-ID <code>{attempt.message_id}</code></p>}
                {attempt.reconciliation && <p>Evidence reference {attempt.reconciliation.provider_reference}</p>}
                {attempt.allowed_outcomes.length > 0 && (
                  <ReconcileForm attempt={attempt} onSaved={(saved) => setAttempts((items) =>
                    items.map((item) => item.id === saved.id ? saved : item)
                  )} />
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
