import React, { useState } from "react";
import { formatDate } from "../lib/format.js";
import { hoursText, money, poName, signedPapers } from "../lib/invoicePackLogic.js";
import Button from "./ui/Button.jsx";
import { PaperEvidenceModal } from "./PaperEvidence.jsx";

// A file kept in ORAC (a signed sheet, an amended PO or the Pastel invoice), opened with the person's own sign-in.
export function StoredFileButton({ fileId, title, children }) {
  const [open, setOpen] = useState(false);
  if (!fileId) return null;
  return (
    <>
      <Button size="sm" aria-haspopup="dialog" onClick={() => setOpen(true)}>{children}</Button>
      <PaperEvidenceModal worksheet={open ? { id: fileId, signed_copy_url: `/api/paper-files/${fileId}` } : null} title={title} caption="" onClose={() => setOpen(false)} />
    </>
  );
}

const Fact = ({ label, children }) => (
  <div className="min-w-0"><dt className="text-ux-secondary text-orac-text-secondary">{label}</dt><dd className="break-words text-ux-body font-semibold text-orac-text-primary">{children}</dd></div>
);

function Lines({ title, rows, render }) {
  if (!rows.length) return null;
  return (
    <div>
      <h4 className="text-ux-label font-semibold text-orac-text-primary">{title}</h4>
      <ul className="mt-1 divide-y divide-orac-border-default border-y border-orac-border-default">
        {rows.map((row, index) => <li key={index} className="py-2 text-ux-body text-orac-text-primary">{render(row)}</li>)}
      </ul>
    </div>
  );
}

// The evidence in one pack. Sales, Finance and the client all see exactly this.
export default function InvoicePackContent({ content }) {
  const { job_card: job, quotation, purchase_order: po, time, hours, materials, deliveries } = content;
  const jobCards = content.job_cards || [];
  const multipleJobs = jobCards.length > 1;
  const papers = signedPapers(time);
  return (
    <div className="space-y-5" data-evidence="invoice-pack-content">
      <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Fact label={multipleJobs ? "Job Cards" : "Job Card"}>{multipleJobs ? jobCards.map((item) => item.number).join(", ") : job.number}</Fact>
        <Fact label="Site">{content.site || "Not recorded"}</Fact>
        <Fact label="Quotation">{quotation?.number || "Not linked"}</Fact>
        <Fact label="PO">{po ? `${po.reference} (${money(po.amount, po.currency)})` : "Not recorded"}</Fact>
      </dl>

      <Lines title="Amended PO" rows={po?.amendments || []} render={(item) => (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>{formatDate(item.approved_at)}: {money(item.previous_amount, po.currency)} changed to {money(item.new_amount, po.currency)}{item.previous_reference && item.previous_reference !== item.reference ? `, ${poName(item.previous_reference)} changed to ${item.reference}` : ""}</span>
          <StoredFileButton fileId={item.document_file_id} title={`Amended ${poName(item.reference)}`}>Open amended PO</StoredFileButton>
        </div>
      )} />

      {time.length > 0 && (
        <div>
          <h4 className="text-ux-label font-semibold text-orac-text-primary">Approved time: {hours.total} {Number(hours.total) === 1 ? "hour" : "hours"}, {hours.workers} {hours.workers === 1 ? "worker" : "workers"}</h4>
          {papers.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {papers.map((paper) => <StoredFileButton key={paper.id} fileId={paper.id} title={`Signed paper ${paper.reference}`}>Open {paper.reference}</StoredFileButton>)}
            </div>
          )}
          <div className="mt-2 max-h-96 overflow-auto rounded-lg border border-orac-border-default">
            <table className="w-full text-left text-ux-body">
              <thead className="sticky top-0 bg-orac-surface-muted text-ux-secondary text-orac-text-secondary"><tr>{[...(multipleJobs ? ["Job Card"] : []), "Date", "Worker", "Hours", "Paper"].map((name) => <th key={name} scope="col" className="px-3 py-2 font-semibold">{name}</th>)}</tr></thead>
              <tbody className="divide-y divide-orac-border-default">
                {time.map((row) => (
                  <tr key={row.timesheet_id} className="align-top text-orac-text-primary">
                    {multipleJobs && <td className="whitespace-nowrap px-3 py-2">{row.job_card_number || "Not linked"}</td>}
                    <td className="whitespace-nowrap px-3 py-2">{formatDate(row.work_date)}</td>
                    <td className="px-3 py-2">{row.worker}{row.trade && <span className="block text-ux-secondary text-orac-text-secondary">{row.trade}</span>}</td>
                    <td className="px-3 py-2 tabular-nums">{hoursText(row)}</td>
                    <td className="px-3 py-2 text-ux-secondary text-orac-text-secondary">{row.paper_reference || "None"}{row.signed_by && <span className="block">Signed by {row.signed_by}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Lines title="Materials used" rows={materials} render={(item) => `${multipleJobs && item.job_card_number ? `${item.job_card_number} · ` : ""}${item.description}: ${item.quantity} ${item.unit}`.trim()} />
      <Lines title="Goods delivered" rows={deliveries} render={(item) => `${multipleJobs ? `${item.job_card_number || "Job not linked"} · ` : ""}${item.description}: ${item.quantity} ${item.unit}${item.delivery_number ? `, delivery ${item.delivery_number}` : ""}${item.proof_of_delivery ? `, proof ${item.proof_of_delivery}` : ""}`} />
    </div>
  );
}
