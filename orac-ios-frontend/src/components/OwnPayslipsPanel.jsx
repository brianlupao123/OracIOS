import React, { useEffect, useState } from "react";
import { documents } from "../api/client.js";
import Button from "./ui/Button.jsx";
import Notice from "./ui/Notice.jsx";
import PayslipEmailPanel from "./PayslipEmailPanel.jsx";

export default function OwnPayslipsPanel() {
  const [list, setList] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [revealed, setRevealed] = useState(null);

  useEffect(() => {
    let active = true;
    documents.listOwnPayslips()
      .then((data) => { if (active) setList(data); })
      .catch((err) => { if (active) setError(err.message); });
    return () => { active = false; };
  }, []);

  async function prepare(id) {
    if (list.records.find((record) => record.id === id)?.issued) return;
    await documents.issueOwnPayslip(id);
    setList((current) => ({ ...current, records: current.records.map((record) =>
      record.id === id ? { ...record, issued: true } : record
    ) }));
  }

  async function download(id) {
    setBusy(id);
    setRevealed(null);
    setError("");
    try {
      await prepare(id);
      await documents.downloadOwnPayslip(id);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  async function reveal(id) {
    if (revealed?.id === id) {
      setRevealed(null);
      return;
    }
    setBusy(id);
    setRevealed(null);
    setError("");
    try {
      const { password } = await documents.getOwnPayslipPassword(id);
      setRevealed({ id, password });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  if (!list?.available) return error ? <Notice variant="error">{error}</Notice> : null;

  return (
    <section aria-labelledby="own-payslips-title" className="space-y-3 rounded-lg border border-orac-border-default p-4">
      <h2 id="own-payslips-title" className="text-ux-section">My payslips</h2>
      {error && <Notice variant="error">{error}</Notice>}
      {list.records.length === 0 ? <p className="text-ux-body">No approved payslips are available.</p> : (
        <>
          <p className="text-ux-body text-orac-text-muted">
            Download your PDF, then reveal its password here. Hide it again when you are finished.
          </p>
          <ul className="space-y-3">
            {list.records.map((record) => (
              <li key={record.id} className="space-y-2 rounded-lg border border-orac-border-default p-3 text-ux-body">
                <p className="font-semibold">{record.period_start} to {record.period_end}</p>
                <p className="text-orac-text-muted">{record.reference} · Revision {record.source_revision} · {record.currency}{record.superseded ? " · Superseded" : ""}</p>
                <div className="flex flex-wrap gap-2">
                  <Button disabled={Boolean(busy)} onClick={() => download(record.id)}>Download protected PDF</Button>
                  <Button
                    disabled={Boolean(busy) || !record.issued}
                    aria-expanded={revealed?.id === record.id}
                    onClick={() => reveal(record.id)}
                  >
                    {revealed?.id === record.id ? "Hide password" : "Reveal password"}
                  </Button>
                </div>
                {revealed?.id === record.id && <p role="status">PDF password <code className="break-all">{revealed.password}</code></p>}
              </li>
            ))}
          </ul>
        </>
      )}
      {list.records.length > 0 && <PayslipEmailPanel records={list.records} onPrepare={prepare} />}
    </section>
  );
}
