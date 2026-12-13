// This is an arithmetic preview, scoped to balances freshly read from the
// settlement endpoint. No receipt, credit or ledger entry is created here.
function cents(value) {
  const text = String(value ?? "").trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) throw Error("Use a positive amount with up to two decimal places.");
  const [whole, fraction = ""] = text.split(".");
  const result = Number(whole + fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(result)) throw Error("Check the amount entered.");
  return result;
}
export function planAllocation(amount, invoices, amounts) {
  const received = cents(amount);
  if (!received || !invoices.length) throw Error("Enter the receipt amount and choose a customer.");
  const ids = new Set();
  let remaining = received;
  const rows = invoices.map(invoice => {
    if (!invoice.id || ids.has(invoice.id) || !invoice.client_id || invoice.client_id !== invoices[0].client_id ||
        !/^[A-Z]{3}$/.test(invoice.currency) || invoice.currency !== invoices[0].currency) {
      throw Error("Choose different invoices for one customer in the same currency.");
    }
    ids.add(invoice.id);
    const due = cents(invoice.outstanding);
    const applied = cents(amounts[invoice.id] || 0);
    if (applied > due) throw Error("Amount exceeds the balance on " + invoice.invoice_number + ".");
    if (applied > remaining) throw Error("The allocations exceed the payment received.");
    remaining -= applied;
    return { id: invoice.id, applied: applied / 100, balance: (due - applied) / 100 };
  });
  return { rows, applied: (received - remaining) / 100, unallocated: remaining / 100 };
}
