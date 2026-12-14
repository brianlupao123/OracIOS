import React, { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { getStaffIdCard } from "../api/client.js";
import Button from "../components/ui/Button.jsx";
import { ErrorBanner, PageEmptyState, PageLoadingSkeleton } from "../components/PageStates.jsx";
import { ICONS } from "../components/icons.jsx";

export default function StaffIdCardPrintPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState("");
  const [exporting, setExporting] = useState(false);
  const [printError, setPrintError] = useState("");

  useEffect(() => {
    setData(null);
    setError("");
    setPending("");
    setPrintError("");
    let active = true;
    getStaffIdCard(id).then(card => {
      if (active) setData(card);
    }).catch(err => {
      if (!active) return;
      // 409 is an expected state (no Staff ID or no card yet), not a fault: say what to do next.
      if (err.status === 409) setPending(err.message);
      else setError(err.message);
    });
    return () => { active = false; };
  }, [id]);

  const card = data?.id === id ? data : null;

  async function download() {
    if (!card || exporting) return;
    setExporting(true);
    setPrintError("");
    try {
      const { buildStaffCardPdf } = await import("../lib/staffCardPdf.js");
      const bytes = await buildStaffCardPdf(card);
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "ORAC-Staff-Card-" + card.staff_id + ".pdf";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      setPrintError("The print PDF could not be made. Try again or ask Administration to check the card photo.");
    } finally {
      setExporting(false);
    }
  }

  return (
    <main className="min-h-screen bg-orac-surface-muted">
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b border-orac-border-default bg-orac-surface px-4 py-2.5">
        <Button variant="secondary" size="sm" onClick={() => navigate(-1)}>Back</Button>
        {card && <Button variant="primary" size="sm" disabled={exporting} onClick={download}>
          {exporting ? "Preparing PDF…" : "Download print PDF"}
        </Button>}
        <span className="ml-auto text-ux-caption text-orac-text-muted">ORAC Staff ID Card</span>
      </div>
      <div className="px-4 py-6">
        {error && <ErrorBanner message={error} />}
        {pending && <PageEmptyState iconPath={ICONS.users} title="Your Staff ID card is not ready yet"
          subtitle={`${pending} Ask Administration (Admin or HR) to issue your card. It will then appear here to view and print.`} />}
        {printError && <ErrorBanner message={printError} />}
        {!error && !pending && !card && <PageLoadingSkeleton label="Loading Staff ID card" rows={1} />}
        {card && <>
          <p className="mb-3 text-center text-ux-secondary text-orac-text-secondary">Print the PDF at Actual size (100%) to keep both card faces at the correct size.</p>
          <iframe title="Issued ORAC Staff ID Card, front and back" sandbox="" srcDoc={card.print_html}
            className="block h-[460px] w-full border-0 min-[740px]:h-[238px]" />
        </>}
      </div>
    </main>
  );
}
