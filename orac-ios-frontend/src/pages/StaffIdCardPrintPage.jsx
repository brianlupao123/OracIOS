import React, { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { getStaffIdCard } from "../api/client.js";
import Button from "../components/ui/Button.jsx";
import { ErrorBanner, PageLoadingSkeleton } from "../components/PageStates.jsx";

// Fetch scoped card data and render the card locally. The card itself
// is a fixed CR80 size (85.6mm x 54mm) — only the surrounding page chrome needs to adapt between
// a desktop-width and a phone-width viewport, so the card is centered and does not stretch.
// Colours below are var(--orac-*) tokens from src/index.css, not raw hex, so the card stays on
// the same design-token system as the rest of the app even though it needs its own print CSS.
const CARD_STYLES = `
.sic-wrap{min-height:calc(100vh - 48px);display:flex;align-items:center;justify-content:center;padding:16px;background:var(--orac-surface-muted)}
.sic-card{width:85.6mm;height:54mm;max-width:92vw;padding:4mm 5mm;background:linear-gradient(135deg,var(--orac-brand-a),var(--orac-brand-b));color:white;border-radius:3mm;display:flex;flex-direction:column;justify-content:space-between;box-shadow:var(--orac-shadow-hover)}
.sic-org{font-size:9px;opacity:.8}
.sic-name{font-size:17px;font-weight:700;margin-top:6px}
.sic-role{font-size:11px;opacity:.85}
.sic-trade{font-size:9px;opacity:.7}
.sic-label{font-size:8px;opacity:.7;margin-top:10px}
.sic-value{font-size:15px;font-weight:700;letter-spacing:1px;font-family:"Courier New",monospace}
.sic-reissue{font-size:8px;opacity:.6;margin-top:6px}
@media print{
  .sic-bar{display:none}
  .sic-wrap{min-height:0;padding:0;background:white}
  .sic-card{box-shadow:none;max-width:none}
  @page{size:85.6mm 54mm;margin:0}
}
`;

export default function StaffIdCardPrintPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    setData(null);
    setError("");
    let active = true;
    getStaffIdCard(id).then((card) => {
      if (active) setData(card);
    }).catch((err) => {
      if (active) setError(err.message);
    });
    return () => { active = false; };
  }, [id]);
  const card = data?.id === id ? data : null;

  return (
    <>
      <style>{CARD_STYLES}</style>
      <div className="sic-bar sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b border-orac-border-default bg-orac-surface px-4 py-2.5">
        <Button variant="secondary" size="sm" onClick={() => navigate(-1)}>Back</Button>
        {card && <Button variant="primary" size="sm" onClick={() => window.print()}>Print card</Button>}
        <span className="ml-auto text-ux-caption text-orac-text-muted">ORAC Staff ID</span>
      </div>
      <div className="sic-wrap">
        {error && <ErrorBanner message={error} />}
        {!error && !card && <PageLoadingSkeleton label="Loading Staff ID card" rows={1} />}
        {card && (
          <div className="sic-card">
            <div>
              <div className="sic-org">ORAC Systems — Staff ID</div>
              <div className="sic-name">{card.name}</div>
              <div className="sic-role">{card.role}</div>
              {card.trade && <div className="sic-trade">{card.trade}</div>}
            </div>
            <div>
              <div className="sic-label">ORAC Staff ID (not a payroll number)</div>
              <div className="sic-value">{card.staff_id}</div>
              <div className="sic-reissue">
                {card.reissue_count > 0
                  ? `Reissued ${card.reissue_count} time${card.reissue_count === 1 ? "" : "s"}${card.last_issued_at ? ` · last ${new Date(card.last_issued_at).toLocaleDateString()}` : ""}`
                  : card.last_issued_at ? `Issued ${new Date(card.last_issued_at).toLocaleDateString()}` : "Not yet issued"}
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
