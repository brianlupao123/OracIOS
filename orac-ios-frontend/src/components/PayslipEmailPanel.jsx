import React, { useEffect, useState } from "react";
import { documents } from "../api/client.js";
import Button from "./ui/Button.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";
import Notice from "./ui/Notice.jsx";

const outcomes = {
  provider_accepted: "Mail provider accepted the delivery. Check your inbox.",
  reserved: "The send was reserved. Wait for Finance to confirm the outcome.",
  held: "Delivery is on hold. Contact Finance to confirm the outcome.",
  receipt_confirmed: "Finance recorded that the inbox received this version."
};

export default function PayslipEmailPanel({ records, onPrepare }) {
  const [contact, setContact] = useState(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    documents.payslipEmailStatus()
      .then((status) => { if (active) setContact(status); })
      .catch((err) => { if (active) setError(err.message); });
    return () => { active = false; };
  }, []);

  async function perform(action) {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (!contact?.available) return error ? <Notice variant="error">{error}</Notice> : null;
  const current = records.filter((item) => !item.superseded);

  return (
    <section aria-labelledby="payslip-email-title" className="space-y-3 border-t border-orac-border-default pt-3 text-ux-body">
      <h3 id="payslip-email-title" className="text-ux-label">Email my payslip</h3>
      {error && <Notice variant="error">{error}</Notice>}
      {message && <Notice variant="info">{message}</Notice>}
      {!contact.verified ? (
        <>
          <p>Verify the email address on your ORAC account before requesting delivery.</p>
          <Button loading={busy} onClick={() => perform(async () => {
            const result = await documents.requestPayslipEmailCode();
            setContact((value) => ({ ...value, ...result }));
            if (result.awaiting_code) setMessage("Check your account inbox for an eight-digit code.");
          })}>Send verification code</Button>
          {contact.awaiting_code && (
            <form onSubmit={(event) => {
              event.preventDefault();
              void perform(async () => {
                const result = await documents.verifyPayslipEmailCode(code);
                setCode("");
                setContact((value) => ({ ...value, ...result, awaiting_code: false }));
              });
            }} className="flex flex-wrap items-end gap-2">
              <Field id="payslip-email-code" label="Verification code">
                <Input id="payslip-email-code" inputMode="numeric" autoComplete="one-time-code"
                  maxLength={8} value={code} onChange={(event) => setCode(event.target.value)} />
              </Field>
              <Button type="submit" loading={busy} disabled={!/^\d{8}$/.test(code)}>Verify email</Button>
            </form>
          )}
        </>
      ) : (
        <>
          <p>The PDF goes to your verified account email. Reveal its password separately in Documents.</p>
          {current.length === 0 && <p>No current approved payslips are available to email.</p>}
          <ul className="space-y-2">
            {current.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center gap-2">
                <span>{item.period_start} to {item.period_end} · Revision {item.source_revision}</span>
                <Button size="sm" disabled={busy} onClick={() => perform(async () => {
                  await onPrepare(item.id);
                  const result = await documents.sendOwnPayslipEmail(item.id);
                  setMessage(outcomes[result.status] || "Contact Finance to confirm your delivery.");
                })}>Send protected PDF</Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
