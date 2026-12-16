import React, { useState } from "react";
import Modal from "./Modal.jsx";
import PaperPhotoField from "./PaperPhotoField.jsx";
import Button from "./ui/Button.jsx";
import Notice from "./ui/Notice.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";
import { paperFiles, paperSheets } from "../api/client.js";
import { hoursSummary } from "../lib/timesheetFormLogic.js";

// Paper Timesheets this person saved as drafts (for example from Excel), one line per signed paper. The photo is
// attached once and the whole sheet is sent together. Nothing is sent if any Timesheet is refused.
export default function PaperDraftsPanel({ groups, jobLabel, onSent }) {
  const [openKey, setOpenKey] = useState("");
  const [photo, setPhoto] = useState("");
  const [signed, setSigned] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState([]);
  const [removing, setRemoving] = useState("");
  const group = groups.find((item) => item.key === openKey) || null;

  const open = (key) => { setOpenKey(key); setPhoto(""); setSigned(false); setProblems([]); setRemoving(""); };
  const close = () => { if (!busy) open(""); };

  async function send() {
    setBusy(true); setProblems([]);
    try {
      const file = photo ? await paperFiles.upload(group.sheets[0].dispatch_card_id, photo) : null;
      const sent = await paperSheets.sendDrafts(group.sheets.map((sheet) => sheet.id), file?.id, signed);
      open("");
      onSent(`${sent.count} ${sent.count === 1 ? "Timesheet" : "Timesheets"} from paper ${group.reference} recorded for review.`);
    } catch (err) {
      setProblems([err.message, ...(err.issues || []).map((issue) => issue.message)]);
    } finally { setBusy(false); }
  }

  async function remove(sheet) {
    setBusy(true); setProblems([]);
    try {
      await paperSheets.removeDraft(sheet.id);
      setRemoving("");
      onSent(`Draft for ${sheet.worker_name || sheet.technician_name} on ${sheet.work_date} removed.`);
    } catch (err) {
      setProblems([err.message]);
    } finally { setBusy(false); }
  }

  if (!groups.length) return null;
  return (
    <section aria-labelledby="paper-drafts-heading" className="rounded-xl border border-orac-border-default bg-orac-surface p-4">
      <h2 id="paper-drafts-heading" className="text-ux-label font-semibold text-orac-text-primary">Paper drafts to send</h2>
      <ul className="mt-2 divide-y divide-orac-border-default">
        {groups.map((item) => (
          <li key={item.key} className="flex flex-wrap items-center justify-between gap-3 py-2">
            <div className="min-w-0">
              <p className="break-words text-ux-body font-semibold">{item.reference}</p>
              <p className="text-ux-secondary text-orac-text-secondary">{item.sheets.length} {item.sheets.length === 1 ? "Timesheet" : "Timesheets"}, {item.hours} hours{item.missingPhoto ? ", photo needed" : ""}</p>
            </div>
            <Button size="sm" onClick={() => open(item.key)}>Check and send</Button>
          </li>
        ))}
      </ul>

      <Modal title={group ? `Send paper ${group.reference}` : "Send paper"} isOpen={Boolean(group)} onClose={close} size="3xl">
        {group && (
          <div className="space-y-4">
            {problems.length > 0 && <Notice variant="error" title="Please check"><ul className="list-disc space-y-1 pl-5">{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul></Notice>}
            <p className="text-ux-body">Signed by {group.signatory}. {group.sheets.length} {group.sheets.length === 1 ? "Timesheet" : "Timesheets"}, {group.hours} hours.</p>
            <p className="text-ux-secondary text-orac-text-secondary">Wrong worker? Remove that row, then enter it again for the correct worker.</p>
            <div className="max-h-72 overflow-auto">
              <table className="w-full text-left text-ux-body">
                <thead><tr className="border-b border-orac-border-default text-ux-label"><th className="py-1.5 pr-3">Date</th><th className="py-1.5 pr-3">Worker</th><th className="py-1.5 pr-3">Job Card</th><th className="py-1.5 pr-3">Hours</th><th className="py-1.5"><span className="sr-only">Remove</span></th></tr></thead>
                <tbody>
                  {[...group.sheets].sort((a, b) => a.work_date.localeCompare(b.work_date) || String(a.worker_name).localeCompare(String(b.worker_name))).map((sheet) => (
                    <tr key={sheet.id} className="border-b border-orac-border-default"><td className="whitespace-nowrap py-1.5 pr-3">{sheet.work_date}</td><td className="py-1.5 pr-3">{sheet.worker_name || sheet.technician_name}</td><td className="py-1.5 pr-3">{jobLabel(sheet.dispatch_card_id)}</td><td className="py-1.5 pr-3">{hoursSummary(sheet)}</td>
                      <td className="py-1.5 text-right">
                        {removing === sheet.id ? (
                          <span className="inline-flex flex-wrap justify-end gap-2">
                            <Button size="sm" variant="danger" disabled={busy} onClick={() => remove(sheet)}>Remove draft</Button>
                            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setRemoving("")}>Keep</Button>
                          </span>
                        ) : (
                          <Button size="sm" variant="ghost" disabled={busy} aria-label={`Remove ${sheet.worker_name || sheet.technician_name}, ${sheet.work_date}`} onClick={() => setRemoving(sheet.id)}>Remove</Button>
                        )}
                      </td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            {group.missingPhoto > 0 && (
              <div>
                <p className="mb-1.5 text-ux-label">Photo or scan of the signed sheet</p>
                <PaperPhotoField value={photo} onChange={setPhoto} onError={(message) => setProblems(message ? [message] : [])} mode="sheet" idPrefix="drafts-paper" disabled={busy} />
              </div>
            )}
            <Field id="paper-signed" label="The client supervisor signed this paper to approve the work for invoicing.">
              <Input id="paper-signed" type="checkbox" className="!w-5 !min-h-5 !p-0" checked={signed} onChange={event => setSigned(event.target.checked)} />
            </Field>
            <div className="flex flex-wrap justify-end gap-2 border-t border-orac-border-default pt-4">
              <Button variant="ghost" disabled={busy} onClick={close}>Cancel</Button>
              <Button variant="primary" loading={busy} disabled={group.missingPhoto > 0 && !photo} onClick={send}>{signed ? "Record signed paper for review" : "Send to the client"}</Button>
            </div>
          </div>
        )}
      </Modal>
    </section>
  );
}
