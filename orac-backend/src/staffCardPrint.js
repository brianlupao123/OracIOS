import { readFileSync } from "node:fs";
import QRCode from "qrcode";
import { STAFF_CARD_CODE, staffCardDay } from "./staffCardAssets.js";

const logo = "data:image/png;base64," + readFileSync(new URL("../assets/orac-systems-logo.png", import.meta.url)).toString("base64");
const dates = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Harare", day: "2-digit", month: "short", year: "numeric" });

export function decorateStaffCard(model, issued) {
  const code = STAFF_CARD_CODE.test(issued?.code || "") ? issued.code : null;
  const qr = code ? QRCode.create(code, { errorCorrectionLevel: "M" }).modules : null;
  const qrRows = qr ? Array.from({ length: qr.size }, (_, row) =>
    Array.from({ length: qr.size }, (_, col) => qr.get(row, col) ? "1" : "0").join("")) : [];
  const expiry = issued?.expires_on || null;
  return {
    ...model, ...issued?.identity, logo_data_url: logo, photo_data_url: issued?.photo_data_url || null,
    expires_on: expiry, expires_label: expiry ? dates.format(new Date(expiry + "T12:00:00Z")) : null,
    issued_label: model.last_issued_at ? dates.format(new Date(model.last_issued_at)) : null,
    card_status: !code ? "Legacy issue" : expiry && expiry < staffCardDay() ? "Expired" : "Active",
    attendance_enabled: model.role === "Technician" && Boolean(issued?.attendance_expires_at),
    verification_code: code, qr_rows: qrRows
  };
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, ch =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

function qrSvg(rows) {
  if (!rows?.length) return "";
  const size = rows.length + 8;
  const dots = rows.flatMap((row, y) => [...row].map((cell, x) =>
    cell === "1" ? `M${x + 4},${y + 4}h1v1h-1z` : "")).join("");
  return `<svg class="qr" role="img" aria-label="Staff card verification QR" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path fill="#071c34" d="${dots}"/></svg>`;
}

const styles = `
*{box-sizing:border-box}body{margin:0;background:transparent;color:#092b4b;font:12px Arial,sans-serif}
.sheet{display:flex;flex-wrap:wrap;justify-content:center;gap:12px;padding:12px}
.face{position:relative;width:85.60mm;height:53.98mm;overflow:hidden;border:1px solid #c9dce9;border-radius:3mm;background:white}
.card-head{display:flex;align-items:center;gap:8px;padding:10px 13px;background:#eef7fc;border-bottom:2px solid #278bc8;height:51px}
.card-head img{width:29px;height:29px}.brand{font-size:13px;font-weight:800;color:#004681}.owner{font-size:8px;color:#304d64}
.label{margin-left:auto;color:#004681;font-size:9px;font-weight:bold;letter-spacing:.55px;text-align:right}
.front-main{display:grid;grid-template-columns:77px minmax(0,1fr);gap:12px;padding:10px 13px}
.portrait{width:77px;height:94px;display:grid;place-items:center;border-radius:5px;border:1px solid #a6c7de;background:#e5f2fb;color:#446887;font-size:9px;text-align:center;overflow:hidden}
.portrait img{width:100%;height:100%;object-fit:cover;object-position:50% 35%;min-height:0}
.person{font-size:16px;line-height:1.08;font-weight:800;overflow-wrap:anywhere;margin:0 0 3px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.person-detail{font-size:9px;color:#294c68;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}
.id-label{margin-top:6px;font-size:8px;color:#335877;font-weight:bold;letter-spacing:.35px}
.id-number{font:800 17px/1.18 "Courier New",monospace;color:#004781;letter-spacing:.5px}
.status{margin-top:3px;font-size:8px;color:#133b59;overflow-wrap:anywhere}
.foot{position:absolute;bottom:0;left:0;right:0;border-top:2px solid #2995d1;height:33px;padding:5px 13px;background:#eaf5fb;color:#123c5d;display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:8px;font-weight:bold}
.back-main{display:grid;grid-template-columns:84px minmax(0,1fr);gap:10px;align-items:center;padding:9px 13px}
.qr{width:84px;height:84px;display:block}.no-qr{border:1px solid #a6c7de;padding:8px;color:#335877;font-size:9px}
.verify{font-size:9px;line-height:1.35}.verify strong{display:block;color:#004681;font-size:11px;margin-bottom:3px}
.code{margin-top:4px;font:700 8px/1.3 "Courier New",monospace;color:#004681;overflow-wrap:anywhere}
@media(max-width:350px){.sheet{padding:4px}.face{max-width:100%}.front-main{grid-template-columns:70px minmax(0,1fr);gap:8px}.portrait{width:70px}}
@media print{@page{size:A4 portrait;margin:7mm}body{print-color-adjust:exact;-webkit-print-color-adjust:exact}.sheet{gap:7mm;padding:0;justify-content:center}.face{break-inside:avoid}}
`;

export function renderStaffIdCardHtml(input) {
  const card = input.logo_data_url ? input : decorateStaffCard(input, null);
  const e = escapeHtml;
  const portrait = card.photo_data_url ? `<img alt="Staff portrait" src="${e(card.photo_data_url)}">` : "Photo not supplied";
  const head = label => `<div class="card-head"><img alt="" src="${logo}"><div><div class="brand">ORAC Systems</div><div class="owner">Handon Enterprises (Pvt) Ltd</div></div><div class="label">${label}</div></div>`;
  const issued = (card.reissue_count > 0 ? `Reissued ${card.reissue_count} time${card.reissue_count === 1 ? "" : "s"} · last ` : "Issued ") + (card.issued_label || "—");
  const scanUse = card.attendance_enabled ? "Clock in or out under Attendance with your PIN." : "Administration → Verify Staff Card.";
  const verification = card.verification_code
    ? `<div>${qrSvg(card.qr_rows)}</div><div class="verify"><strong>${card.attendance_enabled ? "Scan for attendance" : "Verify this card"}</strong>${scanUse}<br>Scan the code or enter it manually.<div class="code">${e(card.verification_code)}</div></div>`
    : '<div class="no-qr">Legacy card</div><div class="verify"><strong>Verification unavailable</strong>Ask Administration to reissue this card to enable scanning.</div>';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>ORAC Staff ID</title><style>${styles}</style></head>
<body><main class="sheet" aria-label="Staff ID Card front and back">
<section class="face" aria-label="Front">${head("STAFF ID CARD")}<div class="front-main"><div class="portrait">${portrait}</div><div><h1 class="person">${e(card.name)}</h1><div class="person-detail">${e([card.role, card.trade].filter(Boolean).join(" · "))}</div><div class="id-label">ORAC Staff ID (not a payroll number)</div><div class="id-number">${e(card.staff_id)}</div><div class="status">${e(card.card_status)}${card.expires_label ? " · Expires " + e(card.expires_label) : ""}</div></div></div><div class="foot"><span>${e(issued)}</span><span>ORAC STAFF IDENTIFICATION</span></div></section>
<section class="face" aria-label="Back">${head("CARD VERIFICATION")}<div class="back-main">${verification}</div><div class="foot"><span>Return to ORAC Systems, Harare.</span><span>${card.attendance_enabled ? "Attendance requires PIN" : "Staff identification only"}</span></div></section>
</main></body></html>`;
}
