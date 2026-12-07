import React, { useEffect, useState } from "react";
import { reports } from "../api/client.js";
import Button from "./ui/Button.jsx";
import Notice from "./ui/Notice.jsx";
import Modal from "./Modal.jsx";
import DataTable from "./DataTable.jsx";

const amounts = [
  ["gross_minor", "Gross pay"],
  ["deductions_minor", "Deductions"],
  ["net_minor", "Net pay"]
];

export default function PayslipBatchReview({ batchId, onClose, onApproved }) {
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState("");
  const [approving, setApproving] = useState(false);

  useEffect(() => {
    let open = true;
    reports.getPayslipImport(batchId)
      .then((data) => { if (open) setDetail(data); })
      .catch((err) => { if (open) setError(err.message); });
    return () => { open = false; };
  }, [batchId]);

  async function approve() {
    if (!detail?.can_approve || approving) return;
    setApproving(true);
    setError("");
    try {
      const approved = await reports.approvePayslipImport(batchId, detail.reviewed_hash);
      setDetail((current) => ({ ...current, ...approved, can_approve: false }));
      onApproved();
    } catch (err) {
      setError(err.message);
      if (err.status === 409 || err.status === 403) {
        setDetail((current) => ({ ...current, can_approve: false }));
      }
    } finally {
      setApproving(false);
    }
  }

  return (
    <Modal title="Review payroll batch" isOpen onClose={onClose} nativeDialog size="3xl">
      <div className="space-y-3 text-ux-body">
        {error && <Notice variant="error">{error}</Notice>}
        {!detail && !error && <p role="status">Loading saved payroll batch…</p>}
        {detail && (
          <>
            <div>
              <p className="break-words font-semibold">{detail.source_reference} · Revision {detail.source_revision}</p>
              <p className="text-orac-text-muted">{detail.period_start} to {detail.period_end} · {detail.currency} minor units</p>
            </div>
            <dl className="grid gap-2 sm:grid-cols-3">
              {amounts.map(([key, label]) => (
                <div key={key}>
                  <dt>{label}</dt>
                  <dd className="font-semibold tabular-nums">{detail.totals[key].toLocaleString()}</dd>
                </div>
              ))}
            </dl>
            <DataTable
              title="Saved payroll amounts"
              columns={["Employee code", ...amounts.map(([, label]) => label)]}
              rows={detail.rows}
              renderRow={(row) => (
                <tr key={row.employee_code}>
                  <td className="px-3 py-2">{row.employee_code}</td>
                  {amounts.map(([key]) => <td key={key} className="px-3 py-2 tabular-nums">{row[key].toLocaleString()}</td>)}
                </tr>
              )}
            />
            {detail.can_approve && (
              <>
                <p>Compare these amounts and worker codes with the approved payroll source before approving this revision.</p>
                <Button type="button" variant="primary" loading={approving} onClick={approve}>
                  {approving ? "Approving…" : "Approve this revision"}
                </Button>
              </>
            )}
            {detail.status === "approved" && <Notice variant="success">Payroll revision approved.</Notice>}
            {detail.status === "superseded" && <Notice variant="info">This revision has been superseded.</Notice>}
            {detail.status === "pending_review" && !detail.can_approve && !error && (
              <Notice variant="info">A second Finance user must approve this batch.</Notice>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
