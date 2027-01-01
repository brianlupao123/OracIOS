import { canApproveQuote, quoteStatusLabel, quoteTotal } from "../quoteModel.js";
import { BUSINESS_TZ } from "./format.js";

const day = new Intl.DateTimeFormat("sv-SE", { timeZone: BUSINESS_TZ, year: "numeric", month: "2-digit", day: "2-digit" });
export function createdDay(quote) {
  if (!quote.created_at) return "";
  const parsed = new Date(quote.created_at);
  return Number.isNaN(+parsed) ? "" : day.format(parsed);
}

export function indexLines(lines) {
  const groups = new Map();
  for (const line of lines) {
    if (!groups.has(line.quotation_id)) groups.set(line.quotation_id, []);
    groups.get(line.quotation_id).push(line);
  }
  return groups;
}

export function quoteAmount(quote, lines) {
  if (Number.isSafeInteger(quote.grand_total_cents)) return quote.grand_total_cents / 100;
  if (quote.total_amount != null && String(quote.total_amount).trim() && Number.isFinite(Number(quote.total_amount))) return Number(quote.total_amount);
  return lines.length ? quoteTotal(lines) : null;
}

export function selectQuotes(records, { view, user, status, from, to, record, order }) {
  return records.filter(q => {
    if (record && q.id !== record) return false;
    if (status && status !== q.status) return false;
    if (view === "review" && !canApproveQuote(q, user)) return false;
    if (view === "revisions" && !q.revision_of_quote_id) return false;
    if (from || to) {
      const date = createdDay(q);
      if (!date || (from && date < from) || (to && date > to)) return false;
    }
    return true;
  }).sort((a,b) => {
    if (order === "number") return String(a.quote_number || a.id).localeCompare(String(b.quote_number || b.id), "en", { numeric: true });
    const delta = (Date.parse(a.created_at) || 0) - (Date.parse(b.created_at) || 0);
    return (order === "oldest" ? delta : -delta) || String(a.id).localeCompare(String(b.id));
  });
}

// Explicit list only. Never serialize the quote object or its evidence and contact fields.
export function quotationColumns(clientName, linesFor) {
  return [
    { title: "Quotation", value: q => q.quote_number || q.id },
    { title: "Pastel reference", value: q => q.pastel_reference },
    { title: "Client", value: q => clientName(q.client_id) },
    { title: "Created", value: createdDay },
    { title: "Lines", value: q => linesFor(q.id).length },
    { title: "Currency", value: q => q.currency || "USD" },
    { title: "Amount", value: q => quoteAmount(q, linesFor(q.id)) },
    { title: "Status", value: q => quoteStatusLabel(q.status) }
  ];
}
