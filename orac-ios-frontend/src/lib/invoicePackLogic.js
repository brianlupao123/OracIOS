// Client invoice pack: the small decisions behind the Sales, Finance and client screens. Pure functions only.
// The server checks everything again (orac-backend/src/invoicePacks.js).

export const money = (amount, currency = "USD") =>
  `${currency} ${Number(amount || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Client references often start with "PO" already, so the word is not repeated. */
export const poName = (reference) => (/^p\.?o\.?[\s#:/-]*\d|^p\.?o\.?[\s#:/-]+\w/i.test(String(reference || "")) ? String(reference) : `PO ${reference || "not recorded"}`);

const cents = (value) => Math.round(Number(value) * 100);
const isAmount = (value) => /^\d+(\.\d{1,2})?$/.test(String(value ?? "").trim());

/** "8 h" or "10 h (8 normal, 2 at 1.5)". */
export function hoursText(row) {
  const parts = [[row.normal, "normal"], [row.ot_15, "at 1.5"], [row.ot_20, "at 2.0"]].filter(([hours]) => hours > 0);
  return parts.length > 1 || row.ot_15 > 0 || row.ot_20 > 0 ? `${row.total} h (${parts.map(([hours, word]) => `${hours} ${word}`).join(", ")})` : `${row.total} h`;
}

/** Each signed paper once, with how many Timesheets were typed from it. */
export function signedPapers(time) {
  const papers = new Map();
  for (const row of time) {
    if (!row.paper_file_id) continue;
    const paper = papers.get(row.paper_file_id) || { id: row.paper_file_id, reference: row.paper_reference || "Signed paper", rows: 0 };
    paper.rows += 1;
    papers.set(row.paper_file_id, paper);
  }
  return [...papers.values()];
}

// What each person acts on comes first in the work list.
const FIRST_FOR = {
  Finance: ["PO_Change_Waiting", "Accepted"],
  Sales: ["Returned", "Records_Changed", "Ready_To_Send"]
};
const ORDER = ["Returned", "Records_Changed", "PO_Change_Waiting", "Accepted", "Ready_To_Send", "With_Client", "Not_Ready", "Invoiced"];
export function sortWork(rows, role) {
  const order = [...(FIRST_FOR[role] || []), ...ORDER];
  return [...rows].sort((a, b) => order.indexOf(a.stage) - order.indexOf(b.stage) || String(b.dispatch_number).localeCompare(String(a.dispatch_number)));
}

export const emptyInvoiceForm = (currency, today) => ({ invoice_number: "", invoice_date: today, due_date: "", currency, net_amount: "", tax_amount: "", total_amount: "", file: "" });

/** { field: message } for what Finance still has to fix. Empty means the form can be saved. */
export function invoiceFormErrors(form, { remaining, currency }) {
  const errors = {};
  if (!form.invoice_number.trim()) errors.invoice_number = "Enter the number printed on the Pastel invoice.";
  if (!form.invoice_date) errors.invoice_date = "Enter the invoice date.";
  for (const [field, label] of [["net_amount", "the amount before tax"], ["tax_amount", "the tax (0 if none)"], ["total_amount", "the invoice total"]]) {
    if (!isAmount(form[field])) errors[field] = `Enter ${label}, for example 1250.00.`;
  }
  if (!errors.net_amount && !errors.tax_amount && !errors.total_amount) {
    if (cents(form.net_amount) + cents(form.tax_amount) !== cents(form.total_amount)) errors.total_amount = "The amount before tax plus the tax must equal the total.";
    else if (cents(form.total_amount) > cents(remaining)) errors.total_amount = `This is more than what is left on the PO (${money(remaining, currency)}).`;
  }
  return errors;
}

export const invoicePayload = (form) => ({
  invoice_number: form.invoice_number.trim(), invoice_date: form.invoice_date, currency: form.currency.trim(),
  net_amount: Number(form.net_amount), tax_amount: Number(form.tax_amount), total_amount: Number(form.total_amount),
  ...(form.due_date ? { due_date: form.due_date } : {}), ...(form.file ? { file_content: form.file } : {})
});

export const emptyAmendmentForm = (po, today) => ({ po_reference: po.reference, new_amount: "", received_on: today, reason: "", file: "" });

export function amendmentFormErrors(form) {
  const errors = {};
  if (!form.po_reference.trim()) errors.po_reference = "Enter the PO reference on the client's document.";
  if (!isAmount(form.new_amount) || !(Number(form.new_amount) > 0)) errors.new_amount = "Enter the full new PO amount, for example 1400.00.";
  if (!form.received_on) errors.received_on = "Enter the date the client sent it.";
  if (form.reason.trim().length < 3) errors.reason = "Say what the client changed.";
  if (!form.file) errors.file = "Attach the client's amended PO.";
  return errors;
}

export const amendmentPayload = (form) => ({
  po_reference: form.po_reference.trim(), new_amount: Number(form.new_amount), received_on: form.received_on, reason: form.reason.trim(), document_content: form.file
});

export function paymentFollowUp(settlement) {
  const approval = "The client approved this invoice for payment.";
  const balance = settlement?.outstanding_amount;
  const paid = settlement?.paid_amount;
  if (balance === 0) return approval + " There is no outstanding balance.";
  if (!Number.isFinite(balance) || balance < 0 || !Number.isFinite(paid) || paid < 0) {
    return approval + " Check the current balance with Finance.";
  }
  if (paid > 0) return approval + " Finance recorded a partial payment. Follow up on the remaining balance.";
  return approval + " Finance can record the receipt when payment arrives.";
}
