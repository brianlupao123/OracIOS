import React, { useEffect, useRef, useState } from "react";
import { documents, invoicePacks } from "../api/client.js";
import { formatDate } from "../lib/format.js";
import { money, poName } from "../lib/invoicePackLogic.js";
import InvoicePackContent, { StoredFileButton } from "./InvoicePackContent.jsx";
import StatusBadge from "./StatusBadge.jsx";
import Button from "./ui/Button.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";
import Notice from "./ui/Notice.jsx";
import Panel from "./ui/Panel.jsx";
import SectionTitle from "./ui/SectionTitle.jsx";
import Textarea from "./ui/Textarea.jsx";

// The client checks the invoice and supporting evidence, then accepts or returns the pack.
const EMPTY = { signer_name: "", signer_role: "", comment: "" };

function Answer({ pack, onSaved }) {
  const [form, setForm] = useState(EMPTY);
  const [returning, setReturning] = useState(false);
  const [errors, setErrors] = useState({});
  const [failed, setFailed] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (name) => (event) => setForm({ ...form, [name]: event.target.value });
  const id = (name) => `pack-${pack.id}-${name}`;

  async function save(decision) {
    const found = {};
    if (!form.signer_name.trim()) found.signer_name = "Enter your full name.";
    if (!form.signer_role.trim()) found.signer_role = "Enter your role.";
    if (decision === "return" && !form.comment.trim()) found.comment = "Say what needs correcting.";
    setErrors(found);
    if (Object.keys(found).length) return;
    setBusy(true);
    setFailed("");
    try {
      await invoicePacks.decide(pack.id, { decision, signer_name: form.signer_name.trim(), signer_role: form.signer_role.trim(), ...(decision === "return" ? { comment: form.comment.trim() } : {}) });
      await onSaved(decision === "accept" ? `${pack.reference} accepted.` : `${pack.reference} returned to ORAC.`);
    } catch (err) {
      setFailed(err.message);
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 border-t border-orac-border-default pt-4">
      {failed && <Notice variant="error">{failed}</Notice>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id={id("name")} label="Your full name" error={errors.signer_name}><Input id={id("name")} autoComplete="name" value={form.signer_name} onChange={set("signer_name")} /></Field>
        <Field id={id("role")} label="Your role" error={errors.signer_role}><Input id={id("role")} autoComplete="organization-title" value={form.signer_role} onChange={set("signer_role")} /></Field>
      </div>
      {returning && <Field id={id("comment")} label="What needs correcting?" error={errors.comment}><Textarea id={id("comment")} maxLength={1000} value={form.comment} onChange={set("comment")} autoFocus /></Field>}
      <div className="flex flex-wrap gap-2">
        {returning
          ? <><Button variant="primary" loading={busy} onClick={() => save("return")}>Return to ORAC</Button><Button disabled={busy} onClick={() => { setReturning(false); setErrors({}); }}>Back</Button></>
          : <><Button variant="primary" loading={busy} onClick={() => save("accept")}>Accept</Button><Button disabled={busy} onClick={() => setReturning(true)}>Something is wrong</Button></>}
      </div>
    </div>
  );
}

export default function ClientInvoicePacks() {
  const [packs, setPacks] = useState([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [openId, setOpenId] = useState("");
  const top = useRef(null);

  async function load() {
    try { setPacks((await invoicePacks.forClient()) || []); } catch (err) { setError(err.message); }
  }
  useEffect(() => { load(); }, []);

  if (!packs.length) return error ? <Notice variant="error">{error}</Notice> : null;
  const waiting = packs.filter((pack) => pack.status === "With_Client").length;

  // On a phone the answer form is far down the page, so the confirmation is brought into view.
  async function saved(message) {
    setOpenId("");
    setNotice(message);
    await load();
    top.current?.scrollIntoView({ block: "start" });
  }

  return (
    <div ref={top} className="scroll-mt-24">
    <Panel data-evidence="client-invoice-packs" className="space-y-4">
      <div>
        <SectionTitle>Invoices and work to approve</SectionTitle>
        <p className="mt-1 text-ux-body text-orac-text-secondary">{waiting ? `${waiting} ${waiting === 1 ? "pack is" : "packs are"} waiting for your answer.` : "Nothing is waiting for your answer."}</p>
      </div>
      {error && <Notice variant="error">{error}</Notice>}
      {notice && <Notice variant="success">{notice}</Notice>}
      <ul className="divide-y divide-orac-border-default">
        {packs.map((pack) => {
          const open = openId === pack.id;
          const { content } = pack;
          return (
            <li key={pack.id} className="space-y-4 py-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-ux-label font-semibold text-orac-text-primary">{pack.reference}</h3>
                  <p className="text-ux-body text-orac-text-secondary">{poName(content.purchase_order.reference)}. {[content.hours.total ? `${content.hours.total} hours` : "", content.deliveries.length ? `${content.deliveries.length} delivered ${content.deliveries.length === 1 ? "item" : "items"}` : ""].filter(Boolean).join(", ")}. Sent {formatDate(pack.sent_at)}.</p>
                  {pack.client_decision?.comment && <p className="text-ux-body text-orac-text-secondary">You returned it: {pack.client_decision.comment}</p>}
                  {pack.invoice && <p className="text-ux-body font-semibold text-orac-text-primary">Invoice {pack.invoice.invoice_number}, {money(pack.invoice.total_amount, pack.invoice.currency)}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge status={pack.status === "With_Client" ? "Waiting_For_You" : pack.status} />
                  <StoredFileButton fileId={pack.invoice?.file_id} title={`Invoice ${pack.invoice?.invoice_number}`}>Open invoice</StoredFileButton>
                  <Button size="sm" onClick={() => documents.download("invoice_packs", pack.id).catch((err) => setError(err.message))}>PDF</Button>
                  <Button size="sm" variant={pack.status === "With_Client" && !open ? "primary" : "secondary"} aria-expanded={open} onClick={() => setOpenId(open ? "" : pack.id)}>{open ? "Close" : pack.status === "With_Client" ? "Check" : "View"}</Button>
                </div>
              </div>
              {open && (
                <>
                  {pack.note && <Notice variant="info">{pack.note}</Notice>}
                  <InvoicePackContent content={content} />
                  {pack.status === "With_Client" && <Answer pack={pack} onSaved={saved} />}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
    </div>
  );
}
