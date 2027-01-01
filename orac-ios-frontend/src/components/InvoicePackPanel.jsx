import { paymentFollowUp } from "../lib/invoicePackLogic.js";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { documents, invoicePacks } from "../api/client.js";
import { canAccessRoute } from "../accessPolicy.js";
import { formatBusinessDate, formatDate } from "../lib/format.js";
import { newRequestId } from "../lib/timesheetFormLogic.js";
import { amendmentFormErrors, amendmentPayload, emptyAmendmentForm, emptyInvoiceForm, invoiceFormErrors, invoicePayload, money, poName } from "../lib/invoicePackLogic.js";
import InvoicePackContent, { StoredFileButton } from "./InvoicePackContent.jsx";
import PaperPhotoField from "./PaperPhotoField.jsx";
import StatusBadge from "./StatusBadge.jsx";
import Button from "./ui/Button.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";
import Notice from "./ui/Notice.jsx";
import Panel from "./ui/Panel.jsx";
import ReasonDialog from "./ui/ReasonDialog.jsx";
import Select from "./ui/Select.jsx";
import SectionTitle from "./ui/SectionTitle.jsx";
import Textarea from "./ui/Textarea.jsx";

// One Job Card, from finished work to the Pastel invoice. Sales sends the evidence, the client answers, and Finance
// records the invoice it issued in Pastel. The server decides what each person may do (`can`).
const today = () => formatBusinessDate(new Date());

function TextField({ form, setForm, errors, setErrors, name, label, hint, prefix, ...input }) {
  const id = `${prefix}-${name}`;
  return (
    <Field id={id} label={label} hint={hint} error={errors[name]}>
      <Input id={id} value={form[name]} onChange={(event) => { setForm({ ...form, [name]: event.target.value }); if (errors[name]) setErrors({ ...errors, [name]: "" }); }} {...input} />
    </Field>
  );
}

export default function InvoicePackPanel({ jobId, user }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const [signedPaper, setSignedPaper] = useState(false);
  const [selectedJobIds, setSelectedJobIds] = useState([jobId]);
  const [selectionLoading, setSelectionLoading] = useState(false);
  const [sentReference, setSentReference] = useState("");
  const [emailRecipient, setEmailRecipient] = useState("");
  const [emailConfirmed, setEmailConfirmed] = useState(false);
  const [emailResendReason, setEmailResendReason] = useState("");
  const [emailRecovery, setEmailRecovery] = useState({ evidence_id: "", outcome: "provider_not_accepted", note: "" });
  const emailRequest = useRef(newRequestId());
  const [replyForm, setReplyForm] = useState({ decision: "accept", signer_name: "", signer_role: "", sender_email: "", reply_reference: "", comment: "", file: "" });
  const [invoiceForm, setInvoiceForm] = useState(null);
  const [poForm, setPoForm] = useState(null);
  const [errors, setErrors] = useState({});
  const [refusing, setRefusing] = useState(false);
  const requestId = useRef(newRequestId());

  const load = useCallback(async (jobIds = null) => {
    try {
      const next = await invoicePacks.get(jobId, jobIds);
      setData(next);
      setSelectedJobIds(next.selected_job_ids || [jobId]);
      setError("");
      return next;
    } catch (err) {
      setError(err.message || "The invoice pack could not be loaded.");
      return null;
    }
  }, [jobId]);
  useEffect(() => { setData(null); setError(""); setNotice(""); setSelectedJobIds([jobId]); load(); }, [jobId, load]);

  async function changeJobSelection(id, checked) {
    if (id === jobId && !checked) return;
    const next = checked ? [...new Set([...selectedJobIds, id])] : selectedJobIds.filter((item) => item !== id);
    setSelectionLoading(true);
    setError("");
    const refreshed = await load(next);
    if (!refreshed) setSelectedJobIds(selectedJobIds);
    setSelectionLoading(false);
  }

  async function run(name, work, done) {
    setBusy(name);
    setError("");
    setNotice("");
    try {
      const result = await work();
      setNotice(typeof done === "function" ? done(result) : done);
      setErrors({});
    } catch (err) {
      setError([err.message, ...(err.problems || []).map((item) => item.message)].join(" "));
    } finally {
      await load();
      setBusy("");
    }
  }

  const send = () => run("send", async () => {
    await invoicePacks.send(jobId, { client_request_id: requestId.current, ...(note.trim() ? { note: note.trim() } : {}),
      selected_job_ids: selectedJobIds,
      ...(signedPaper ? { signed_paper_authorisation: true } : {}) });
    requestId.current = newRequestId();
    setNote("");
    setSignedPaper(false);
  }, signedPaper ? "Signed work recorded for invoicing. The client has not yet approved payment." : "Sent. The client can now check it in their portal.");

  function saveInvoice(event) {
    event.preventDefault();
    const found = invoiceFormErrors(invoiceForm, { remaining: data.remaining_po_amount, currency: po.currency });
    setErrors(found);
    if (Object.keys(found).length) return;
    run("invoice", async () => { await invoicePacks.recordInvoice(latest.id, invoicePayload(invoiceForm)); setInvoiceForm(null); }, `Invoice ${invoiceForm.invoice_number.trim()} recorded.`);
  }

  const sendInvoiceEmail = () => {
    const email = selectedInvoiceEmail;
    if (!email || !data.invoice_email?.can_send || pendingInvoiceEmailAttempt) return;
    if (data.invoice_email.mode === "live_smtp" && !emailConfirmed) return;
    const recovered = recoveredInvoiceEmailAttempt;
    if (recovered && (user?.role !== "Admin" || !emailResendReason.trim() || emailResendReason.trim().length < 10)) return;
    run("email-send", async () => {
      const result = await invoicePacks.sendEmail(latest.id, { recipient_email: email, idempotency_key: emailRequest.current,
        ...(recovered ? { resend_of: recovered.evidence_id, resend_reason: emailResendReason.trim() } : {}) });
      emailRequest.current = newRequestId();
      setEmailConfirmed(false);
      setEmailResendReason("");
      return result;
    }, result => result.mode === "dry-run" ? "Test email recorded. No email left ORAC." : "The mail server accepted the invoice email. Client inbox delivery is not confirmed.");
  };

  function recoverInvoiceEmail(event) {
    event.preventDefault();
    const open = pendingInvoiceEmailAttempt;
    if (!open || user?.role !== "Admin" || emailRecovery.note.trim().length < 10) return;
    run("email-recovery", async () => {
      await invoicePacks.recoverEmail(latest.id, { ...emailRecovery, evidence_id: open.evidence_id });
      setEmailRecovery({ evidence_id: "", outcome: "provider_not_accepted", note: "" });
    }, "Email outcome recorded. Follow the status shown below before sending again.");
  }

  function saveClientReply(event) {
    event.preventDefault();
    const found = {};
    if (!replyForm.signer_name.trim()) found.signer_name = "Enter the client supervisor name.";
    if (!replyForm.signer_role.trim()) found.signer_role = "Enter their role.";
    if (!replyForm.sender_email.trim()) found.sender_email = "Enter the sender email saved for this client.";
    if (!replyForm.reply_reference.trim()) found.reply_reference = "Enter the email subject or reference.";
    if (replyForm.decision === "return" && !replyForm.comment.trim()) found.comment = "Say what needs checking.";
    if (!replyForm.file) found.file = "Attach the email saved as a PDF or its screenshot.";
    setErrors(found);
    if (Object.keys(found).length) return;
    run("reply", async () => {
      await invoicePacks.recordReply(latest.id, { decision: replyForm.decision, signer_name: replyForm.signer_name.trim(), signer_role: replyForm.signer_role.trim(), sender_email: replyForm.sender_email.trim(), checked_sender: true, reply_reference: replyForm.reply_reference.trim(), invoice_number: invoice.invoice_number, ...(replyForm.comment.trim() ? { comment: replyForm.comment.trim() } : {}), document_content: replyForm.file });
      setReplyForm({ decision: "accept", signer_name: "", signer_role: "", sender_email: "", reply_reference: "", comment: "", file: "" });
    }, replyForm.decision === "accept" ? "Client email approval recorded. Finance records payment when it arrives." : "Client query recorded. Sales must review it.");
  }

  function savePo(event) {
    event.preventDefault();
    const found = amendmentFormErrors(poForm);
    setErrors(found);
    if (Object.keys(found).length) return;
    run("po", async () => { await invoicePacks.recordAmendedPo(po.id, amendmentPayload(poForm)); setPoForm(null); }, "Amended PO saved. Finance must check it before it counts.");
  }

  const decidePo = (decision, reason) => run("decide", () => invoicePacks.decideAmendedPo(request.id, { decision, ...(reason ? { note: reason } : {}) }),
    decision === "approve" ? "Amended PO approved." : "Amended PO sent back to Sales.");

  if (!data) return <Panel>{error ? <Notice variant="error">{error}</Notice> : <p role="status" className="text-ux-body text-orac-text-secondary">Loading the invoice pack…</p>}</Panel>;

  const { can, content, problems, packs, changed, invoice, amendment_request: request } = data;
  const po = content.purchase_order;
  const latest = packs[0] || null;
  const closed = problems.some((item) => item.code === "ALREADY_INVOICED");
  const blocked = problems.filter((item) => item.code !== "ALREADY_INVOICED");
  const status = !latest ? (blocked.length ? "Not_Ready" : "Ready_To_Send") : changed ? "Records_Changed" : latest.status;
  const shown = latest && !changed && latest.status !== "Returned" ? latest.content : content;
  const selectedInvoiceEmail = (data.invoice_email?.recipients || []).find(option => option.email === emailRecipient)?.email || data.invoice_email?.recipients?.[0]?.email || "";
  const pendingInvoiceEmailAttempt = (data.email_history || []).find(row => row.recipient_email === selectedInvoiceEmail && row.transport_mode === "live-smtp" && ["send_attempted", "send_uncertain"].includes(row.status) && !row.recovery);
  const recoveredInvoiceEmailAttempt = (data.email_history || []).find(row => row.recipient_email === selectedInvoiceEmail && row.recovery?.outcome === "provider_not_accepted");

  return (
    <Panel data-evidence="invoice-pack-panel" className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SectionTitle>Invoice pack</SectionTitle>
        <StatusBadge status={closed && !latest ? "Invoiced" : status} />
      </div>
      {error && <Notice variant="error">{error}</Notice>}
      {notice && <Notice variant="success">{notice}</Notice>}

      {latest?.status === "Returned" && (
        <Notice variant="warning" title="The client returned this pack">
          “{latest.client_decision.comment}” ({latest.client_decision.signer_name}, {formatDate(latest.client_decision.decided_at)}). Correct the records if they are wrong, then send it again.
        </Notice>
      )}
      {changed && <Notice variant="warning">The records changed after this pack was sent. The client must see the updated pack before Finance invoices it.</Notice>}
      {latest?.status === "With_Client" && !changed && <Notice variant="info">{latest.delivery_record?.channel === "direct_smtp" ? "The mail server accepted the invoice email on " + formatDate(latest.sent_at) + ". The client’s inbox receipt is not confirmed." : "Sent " + formatDate(latest.sent_at) + ". Waiting for the client to accept it or return it."}</Notice>}
      {latest?.status === "Accepted" && !changed && (
        <Notice variant="success">{"Accepted by "}{latest.client_decision.signer_name}, {latest.client_decision.signer_role}, on {formatDate(latest.client_decision.decided_at)}.{!can.record_invoice && !blocked.length ? " Finance can now issue the invoice in Pastel." : ""}</Notice>
      )}
      {blocked.length > 0 && (
        <Notice variant={latest?.status === "Invoiced" ? "info" : "warning"} title={latest?.status === "Invoiced" ? "Before the next invoice" : latest?.status === "Accepted" && !changed ? "Fix this before the invoice is recorded" : "Fix this before it can be sent"}>
          <ul className="list-disc space-y-1 pl-5">{blocked.map((item) => <li key={item.code}>{item.message}</li>)}</ul>
        </Notice>
      )}

      {(can.send || can.prepare_signed_paper) && (
        <div className="space-y-3 border-t border-orac-border-default pt-4">
          {(data.job_options || []).length > 1 && <fieldset aria-describedby="invoice-pack-job-selection-hint" className="space-y-2 rounded-lg border border-orac-border-default p-3">
            <legend className="text-ux-label text-orac-text-primary">Job Cards included in this invoice <span className="ml-1 font-medium text-orac-text-muted">(required)</span></legend>
            <p id="invoice-pack-job-selection-hint" className="text-ux-secondary text-orac-text-muted">Choose whole Job Cards from this quotation. The same approved PO and client are required. Hours within a selected Job Card stay together; make a separate Job Card if work must be split between invoices.</p>
            <div className="space-y-2">
              {(data.job_options || []).map((option) => {
                const locked = Boolean(latest) || !option.can_select || busy || selectionLoading;
                const id = `invoice-pack-job-${option.id}`;
                const label = <span><span className="font-semibold">{option.number}</span>{option.id === jobId ? " · opened Job Card" : ""}{option.reason && !option.can_select ? <span className="block text-ux-secondary text-orac-text-secondary">{option.reason}</span> : null}</span>;
                return <Field key={option.id} id={id} label={label} className="!flex !min-h-11 !items-start !gap-3 !space-y-0 text-ux-body text-orac-text-primary">
                  <Input id={id} type="checkbox" className="!mt-1 !h-5 !w-5 !min-h-5 !p-0" checked={selectedJobIds.includes(option.id)} disabled={locked || option.id === jobId}
                    onChange={(event) => changeJobSelection(option.id, event.target.checked)} />
                </Field>;
              })}
              {selectionLoading && <p role="status" className="text-ux-secondary text-orac-text-secondary">Updating the invoice contents…</p>}
              {latest && <p className="text-ux-secondary text-orac-text-secondary">These Job Cards are fixed because this invoice pack has already started.</p>}
            </div>
          </fieldset>}
          <Field id="pack-note" label="Message to the client (optional)"><Textarea id="pack-note" rows={2} maxLength={1000} value={note} onChange={(event) => setNote(event.target.value)} /></Field>
          {can.prepare_signed_paper && <Field id="signed-paper" label="The client supervisor signed the attached Timesheets to approve the work for invoicing.">
            <Input id="signed-paper" type="checkbox" className="!w-5 !min-h-5 !p-0" checked={signedPaper} onChange={event => setSignedPaper(event.target.checked)} />
          </Field>}
          {(can.send || (can.prepare_signed_paper && signedPaper)) && <Button variant="primary" loading={busy === "send"} disabled={Boolean(busy)} onClick={send}>{signedPaper ? "Prepare invoice from signed work" : latest && (changed || latest.status === "Returned") ? "Send the updated pack" : "Send to client"}</Button>}
        </div>
      )}

      {latest?.status === "Approved_To_Invoice" && <Notice variant="info">The signed work is approved for invoicing. Finance can record the Pastel invoice.</Notice>}
      {latest?.status === "Payment_Approved" && <Notice variant="success">{paymentFollowUp(invoice?.settlement)}</Notice>}
        {latest?.status === "Payment_Query" && <Notice variant="warning">The client queried the invoice by email. Sales should review the saved reply and contact the client.</Notice>}

      {can.record_sent && <div className="space-y-4 border-t border-orac-border-default pt-4">
          <div className="space-y-2">
            <p className="text-ux-body text-orac-text-secondary">Send the Pastel invoice, signed Timesheets and work summary to an approved address saved for this client.</p>
            <Notice variant={data.invoice_email?.mode === "live_smtp" ? "warning" : "info"} title={data.invoice_email?.mode === "live_smtp" ? "Live email is enabled" : "Test mode"}>{data.invoice_email?.message || "No email addresses are available. Ask Admin to save and approve a client contact."}</Notice>
            {(data.invoice_email?.recipients || []).length > 0 ? (
              <Field id="invoice-email-recipient" label="Client email address">
                <Select id="invoice-email-recipient" value={(data.invoice_email.recipients.find(option => option.email === emailRecipient) || data.invoice_email.recipients[0]).email} onChange={event => { setEmailRecipient(event.target.value); setEmailConfirmed(false); }}>
                  {data.invoice_email.recipients.map(option => <option key={option.email} value={option.email}>{option.email} ({option.source})</option>)}
                </Select>
              </Field>
            ) : <p className="text-ux-secondary text-orac-text-secondary">No client address is both saved and on the approved delivery list. Ask Admin to check the client contact and delivery settings.</p>}
            {data.invoice_email?.mode === "live_smtp" && <Field id="invoice-email-confirm" label="I checked the saved client address and these invoice attachments.">
              <Input id="invoice-email-confirm" type="checkbox" className="!w-5 !min-h-5 !p-0" checked={emailConfirmed} onChange={event => setEmailConfirmed(event.target.checked)} />
            </Field>}
            {pendingInvoiceEmailAttempt && <Notice variant="warning">A live email may have reached this address. Do not send again. Admin must check the sent mailbox and record the outcome.</Notice>}
            {recoveredInvoiceEmailAttempt && user?.role !== "Admin" && <Notice variant="warning">Admin confirmed the mail server did not accept the last attempt. Admin must make any retry.</Notice>}
            {user?.role === "Admin" && recoveredInvoiceEmailAttempt && (
              <Field id="invoice-email-resend-reason" label="Reason for the Admin-authorised retry (10 characters minimum)"><Input id="invoice-email-resend-reason" value={emailResendReason} maxLength={500} onChange={event => setEmailResendReason(event.target.value)} /></Field>
            )}
            <Button variant="primary" loading={busy === "email-send"} disabled={Boolean(busy) || !data.invoice_email?.can_send || !(data.invoice_email?.recipients || []).length || pendingInvoiceEmailAttempt || (recoveredInvoiceEmailAttempt && user?.role !== "Admin") || (data.invoice_email?.mode === "live_smtp" && !emailConfirmed) || (recoveredInvoiceEmailAttempt && emailResendReason.trim().length < 10)} onClick={sendInvoiceEmail}>{data.invoice_email?.mode === "live_smtp" ? "Send invoice email" : "Record test email (no delivery)"}</Button>
          </div>
          {user?.role === "Admin" && pendingInvoiceEmailAttempt && (
            <form onSubmit={recoverInvoiceEmail} className="space-y-3 rounded-lg border border-orac-border-default p-3" aria-label="Review uncertain invoice email">
              <p className="text-ux-body text-orac-text-secondary">An earlier send may have reached the client. Check the company sent mailbox before choosing an outcome.</p>
              <Field id="invoice-email-recovery-outcome" label="What did the sent mailbox show?"><Select id="invoice-email-recovery-outcome" value={emailRecovery.outcome} onChange={event => setEmailRecovery({ ...emailRecovery, outcome: event.target.value })}><option value="provider_not_accepted">Mail server did not accept it</option><option value="receipt_confirmed">Client confirmed receipt</option></Select></Field>
              <Field id="invoice-email-recovery-note" label="Evidence checked (10 characters minimum)"><Textarea id="invoice-email-recovery-note" maxLength={500} value={emailRecovery.note} onChange={event => setEmailRecovery({ ...emailRecovery, note: event.target.value })} /></Field>
              <Button type="submit" loading={busy === "email-recovery"} disabled={Boolean(busy) || emailRecovery.note.trim().length < 10}>Record checked outcome</Button>
            </form>
          )}
          <div className="space-y-2">
            <p>Or download a prepared message and send it from company email.</p>
            <Button onClick={() => run("draft", () => invoicePacks.downloadEmailDraft(latest.id), "Email draft downloaded with the invoice and signed work attached.")}>Download email draft</Button>
            <Field id="sent-reference" label="Sent message reference"><Input id="sent-reference" value={sentReference} maxLength={200} onChange={event => setSentReference(event.target.value)} /></Field>
            <Button disabled={Boolean(busy) || sentReference.trim().length < 3} onClick={() => run("sent", async () => { await invoicePacks.recordSent(latest.id, sentReference.trim()); setSentReference(""); }, "Invoice and signed Timesheets marked as sent.")}>Record sent from company email</Button>
          </div>
          {(data.email_history || []).length > 0 && <ul className="space-y-1 text-ux-secondary text-orac-text-secondary" aria-label="Invoice email history">{data.email_history.map(row => <li key={row.evidence_id}>{row.status} · {row.recipient_email} · {formatDate(row.recorded_at)}{row.recovery ? " · Admin checked: " + row.recovery.outcome : ""}</li>)}</ul>}
        </div>}
        {can.record_reply && (
          <form onSubmit={saveClientReply} noValidate className="space-y-4 border-t border-orac-border-default pt-4" aria-label="Record client email reply">
            <p className="text-ux-body text-orac-text-secondary">Record a reply received from the client. Its sender must match a saved client contact or Client Viewer account.</p>
            <Field id="reply-decision" label="Client reply"><Select id="reply-decision" value={replyForm.decision} onChange={event => setReplyForm({ ...replyForm, decision: event.target.value })}><option value="accept">Approved for payment</option><option value="return">Needs checking</option></Select></Field>
            <div className="grid gap-4 sm:grid-cols-2"><TextField prefix="client-reply" form={replyForm} setForm={setReplyForm} errors={errors} setErrors={setErrors} name="signer_name" label="Client supervisor name" /><TextField prefix="client-reply" form={replyForm} setForm={setReplyForm} errors={errors} setErrors={setErrors} name="signer_role" label="Their role" /><TextField prefix="client-reply" form={replyForm} setForm={setReplyForm} errors={errors} setErrors={setErrors} name="sender_email" label="Sender client email" type="email" /><TextField prefix="client-reply" form={replyForm} setForm={setReplyForm} errors={errors} setErrors={setErrors} name="reply_reference" label="Email subject or reference" /></div>
            {replyForm.decision === "return" && <Field id="reply-comment" label="What needs checking?" error={errors.comment}><Textarea id="reply-comment" maxLength={1000} value={replyForm.comment} onChange={event => setReplyForm({ ...replyForm, comment: event.target.value })} /></Field>}
            <Field id="reply-evidence" label="Saved client email or screenshot" hint="Attach a PDF or a clear screenshot for the audit record." error={errors.file}><PaperPhotoField mode="document" idPrefix="client-email-reply" value={replyForm.file} onChange={file => setReplyForm({ ...replyForm, file })} onError={message => setErrors({ ...errors, file: message })} /></Field>
            <Button type="submit" variant="primary" loading={busy === "reply"} disabled={Boolean(busy)}>Record client reply</Button>
          </form>
        )}

      {can.record_invoice && (invoiceForm ? (
        <form onSubmit={saveInvoice} noValidate className="space-y-4 border-t border-orac-border-default pt-4" aria-label="Pastel invoice">
          <p className="text-ux-body text-orac-text-secondary">Copy these from the invoice you issued in Pastel. {money(data.remaining_po_amount, po.currency)} is left on {poName(po.reference)}.</p>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[["invoice_number", "Pastel invoice number", { autoComplete: "off" }], ["invoice_date", "Invoice date", { type: "date", max: today() }], ["due_date", "Due date (optional)", { type: "date" }],
              ["net_amount", `Amount before tax (${po.currency})`, { inputMode: "decimal" }], ["tax_amount", `Tax (${po.currency})`, { inputMode: "decimal" }], ["total_amount", `Invoice total (${po.currency})`, { inputMode: "decimal" }]]
              .map(([name, label, input]) => <TextField key={name} prefix="pastel" form={invoiceForm} setForm={setInvoiceForm} errors={errors} setErrors={setErrors} name={name} label={label} {...input} />)}
          </div>
          <div className="space-y-2">
            <p className="text-ux-label text-orac-text-primary">Pastel invoice file. Required when sending the invoice with signed Timesheets.</p>
            <PaperPhotoField mode="document" idPrefix="pastel-file" value={invoiceForm.file} onChange={(file) => { setInvoiceForm((form) => ({ ...form, file })); setErrors((now) => ({ ...now, file: "" })); }} onError={(message) => setErrors((now) => ({ ...now, file: message }))} />
            {errors.file && <p role="alert" className="text-ux-secondary text-orac-danger-text">{errors.file}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" loading={busy === "invoice"} disabled={Boolean(busy)}>Record invoice</Button>
            <Button onClick={() => { setInvoiceForm(null); setErrors({}); }}>Cancel</Button>
          </div>
        </form>
      ) : (
        <div className="border-t border-orac-border-default pt-4">
          <p className="mb-3 text-ux-body text-orac-text-secondary">Issue the invoice in Pastel first, then record its number and totals here. ORAC does not send anything to Pastel.</p>
          <Button variant="primary" onClick={() => { setErrors({}); setInvoiceForm(emptyInvoiceForm(po.currency, today())); }}>Record the Pastel invoice</Button>
        </div>
      ))}

      {invoice && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-orac-border-default pt-4" data-evidence="pack-invoice">
          <p className="text-ux-body text-orac-text-primary">
            <span className="font-semibold">Invoice {invoice.invoice_number}</span>, {formatDate(invoice.invoice_date)}, {money(invoice.total_amount, invoice.currency)}.
            {invoice.settlement && ` Paid ${money(invoice.settlement.paid_amount, invoice.currency)}, outstanding ${money(invoice.settlement.outstanding_amount, invoice.currency)}.`}
          </p>
          <div className="flex flex-wrap gap-2">
            <StoredFileButton fileId={invoice.file_id} title={`Invoice ${invoice.invoice_number}`}>Open invoice</StoredFileButton>
            {canAccessRoute(user?.role, "/finance") && <Link to="/finance" className="inline-flex min-h-[44px] items-center px-2 text-ux-label font-semibold text-orac-accent hover:underline">Record a receipt</Link>}
          </div>
        </div>
      )}

      {request && (
        <div className="space-y-3 border-t border-orac-border-default pt-4" data-evidence="amended-po-request">
          <h3 className="text-ux-label font-semibold text-orac-text-primary">Amended PO waiting for a check</h3>
          <p className="text-ux-body text-orac-text-primary">{poName(request.previous_reference)} for {money(request.previous_amount, po.currency)} becomes {poName(request.po_reference)} for {money(request.new_amount, po.currency)}. {request.reason}. Recorded by {request.recorded_by}, received {formatDate(request.received_on)}.</p>
          <div className="flex flex-wrap gap-2">
            <StoredFileButton fileId={request.document_file_id} title={`Amended ${poName(request.po_reference)}`}>Open the client's PO</StoredFileButton>
            {can.decide_amended_po && <Button variant="primary" loading={busy === "decide"} disabled={Boolean(busy)} onClick={() => decidePo("approve")}>Approve</Button>}
            {can.decide_amended_po && <Button variant="danger" disabled={Boolean(busy)} onClick={() => setRefusing(true)}>Do not approve</Button>}
          </div>
          {!can.decide_amended_po && <p className="text-ux-secondary text-orac-text-secondary">A Finance user or Admin who did not record it or verify the first PO must check it.</p>}
        </div>
      )}

      <InvoicePackContent content={shown} />

      {can.record_amended_po && (poForm ? (
        <form onSubmit={savePo} noValidate className="space-y-4 border-t border-orac-border-default pt-4" aria-label="Amended PO">
          <p className="text-ux-body text-orac-text-secondary">Use the document the client sent. The current PO is {po.reference} for {money(po.amount, po.currency)}.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            {[["po_reference", "PO reference on the document", { autoComplete: "off" }], ["new_amount", `Full new amount (${po.currency})`, { inputMode: "decimal" }], ["received_on", "Date received", { type: "date", max: today() }], ["reason", "What did the client change?", {}]]
              .map(([name, label, input]) => <TextField key={name} prefix="po" form={poForm} setForm={setPoForm} errors={errors} setErrors={setErrors} name={name} label={label} {...input} />)}
          </div>
          <PaperPhotoField mode="document" idPrefix="po-file" value={poForm.file} onChange={(file) => { setPoForm((form) => ({ ...form, file })); setErrors((now) => ({ ...now, file: "" })); }} onError={(message) => setErrors((now) => ({ ...now, file: message }))} />
          {errors.file && <p role="alert" className="text-ux-secondary text-orac-danger-text">{errors.file}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" loading={busy === "po"} disabled={Boolean(busy)}>Save amended PO</Button>
            <Button onClick={() => { setPoForm(null); setErrors({}); }}>Cancel</Button>
          </div>
        </form>
      ) : <Button onClick={() => { setErrors({}); setPoForm(emptyAmendmentForm(po, today())); }}>The client changed the PO</Button>)}

      {packs.length > 0 && (
        <div className="border-t border-orac-border-default pt-4">
          <h3 className="text-ux-label font-semibold text-orac-text-primary">Packs sent</h3>
          <ul className="mt-2 divide-y divide-orac-border-default">
            {packs.map((pack) => (
              <li key={pack.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-ux-body text-orac-text-primary">
                <span>{pack.reference}, sent {formatDate(pack.sent_at)} by {pack.sent_by}{pack.client_decision?.comment ? `. Client: ${pack.client_decision.comment}` : ""}</span>
                <span className="flex items-center gap-2"><StatusBadge status={pack.status} /><Button size="sm" onClick={() => run("pdf", () => documents.download("invoice_packs", pack.id), "")}>PDF</Button></span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <ReasonDialog isOpen={refusing} title="Do not approve the amended PO" label="What is wrong with it?" confirmText="Send back to Sales" tone="danger"
        onCancel={() => setRefusing(false)} onConfirm={(reason) => { setRefusing(false); decidePo("reject", reason.trim()); }} />
    </Panel>
  );
}
