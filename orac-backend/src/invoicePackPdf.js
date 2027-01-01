// The client invoice pack as one document. It is evidence for the invoice, never the invoice itself.
import { formatMoneyCurrency, humanizeTimestamp } from "./pdfGenerator.js";
import { formatBusinessDate } from "./businessTimezone.js";
import { poName } from "./invoicePacks.js";
import { CONTROLLED_NOTE, companyBlockFromProfile } from "./wave2Documents.js";

const or = (value, fallback = "Not recorded") => (value ? { value: String(value), placeholder: false } : { value: fallback, placeholder: true });
const hours = (value) => (value ? String(value) : "");

export function clientPackPdfModel(pack, status, companyProfile, invoice = null) {
  const { content } = pack;
  const po = content.purchase_order;
  const decision = pack.client_decision;
  const multipleJobs = (content.job_cards || []).length > 1;
  const sections = [
    {
      type: "keyvalue", heading: "Purchase order",
      items: [
        { label: "PO reference", ...or(po?.reference) },
        { label: "PO amount", value: po ? formatMoneyCurrency(po.amount, po.currency) : "Not recorded", placeholder: !po },
        ...(po?.amendments || []).map((item) => ({
          label: `Amended ${formatBusinessDate(item.approved_at) || String(item.approved_at)}`,
          value: `${formatMoneyCurrency(item.previous_amount, po.currency)} to ${formatMoneyCurrency(item.new_amount, po.currency)}${item.previous_reference && item.previous_reference !== item.reference ? ` (was ${poName(item.previous_reference)})` : ""}`
        }))
      ]
    },
    multipleJobs ? {
      type: "table", heading: "Job Cards included",
      columns: [{ label: "Job Card", weight: 1.5 }, { label: "Work", weight: 3 }],
      rows: content.job_cards.map((item) => [item.number, item.title || ""])
    } : null,
    content.time.length ? {
      type: "table", heading: `Approved time: ${content.hours.total} hours, ${content.hours.workers} ${content.hours.workers === 1 ? "worker" : "workers"}`,
      columns: [
        ...(multipleJobs ? [{ label: "Job Card", weight: 1.3 }] : []),
        { label: "Date", weight: 1.1 }, { label: "Worker", weight: 1.7 }, { label: "Trade", weight: 1.1 }, { label: "Normal", weight: 0.7, align: "right" },
        { label: "1.5", weight: 0.5, align: "right" }, { label: "2.0", weight: 0.5, align: "right" }, { label: "Total", weight: 0.6, align: "right" }, { label: "Signed paper", weight: 1.5 }, { label: "Signed by", weight: 1.5 }
      ],
      rows: content.time.map((row) => [...(multipleJobs ? [row.job_card_number || ""] : []), row.work_date, row.worker, row.trade || "", hours(row.normal), hours(row.ot_15), hours(row.ot_20), String(row.total), row.paper_reference || "", row.signed_by || ""]),
      totalsRow: [...(multipleJobs ? [""] : []), "Total", "", "", String(content.hours.normal), String(content.hours.ot_15), String(content.hours.ot_20), String(content.hours.total), "", ""]
    } : null,
    content.materials.length ? {
      type: "table", heading: "Materials used", columns: [...(multipleJobs ? [{ label: "Job Card", weight: 1.3 }] : []), { label: "Material", weight: 3 }, { label: "Quantity", weight: 1, align: "right" }, { label: "Unit", weight: 1 }, { label: "Recorded on", weight: 1.4 }],
      rows: content.materials.map((item) => [...(multipleJobs ? [item.job_card_number || ""] : []), item.description, String(item.quantity), item.unit, item.from === "Timesheet" ? `Timesheet ${item.date}` : "Stores issue"])
    } : null,
    content.deliveries.length ? {
      type: "table", heading: "Goods delivered", columns: [...(multipleJobs ? [{ label: "Job Card", weight: 1.3 }] : []), { label: "Item", weight: 3 }, { label: "Quantity", weight: 1, align: "right" }, { label: "Unit", weight: 1 }, { label: "Delivery", weight: 1.4 }, { label: "Proof of delivery", weight: 1.6 }],
      rows: content.deliveries.map((item) => [...(multipleJobs ? [item.job_card_number || ""] : []), item.description, String(item.quantity), item.unit, item.delivery_number || "", item.proof_of_delivery || ""])
    } : null,
    decision ? {
      type: "keyvalue", heading: "Client answer",
      items: [
        { label: decision.decision === "accept" ? "Accepted by" : "Returned by", value: `${decision.signer_name}, ${decision.signer_role}` },
        { label: "Date", value: humanizeTimestamp(decision.decided_at) },
        ...(decision.comment ? [{ label: "Comment", value: decision.comment }] : [])
      ]
    } : null,
    { type: "notice", tone: "info", text: "This is the evidence for the work or goods listed. It is not a tax invoice. The official invoice is issued separately by ORAC Finance." }
  ];
  return {
    documentType: "CLIENT_INVOICE_PACK", documentTypeLabel: "Invoice Evidence Pack", documentNumber: pack.reference, status: status.replace(/_/g, " "),
    company: companyBlockFromProfile(companyProfile), generatedAtLabel: "Sent", generatedAt: humanizeTimestamp(pack.sent_at), controlledNote: CONTROLLED_NOTE,
    headerMeta: [
      { label: "Client", ...or(content.client?.name) }, { label: "Site", ...or(content.site) },
      { label: multipleJobs ? "Job Cards" : "Job Card", ...or(multipleJobs ? content.job_cards.map((item) => item.number).join(", ") : content.job_card.number) }, { label: "Quotation", ...or(content.quotation?.number) },
      ...(invoice ? [{ label: "Invoice", value: invoice.invoice_number }] : [])
    ],
    sections: sections.filter(Boolean)
  };
}
