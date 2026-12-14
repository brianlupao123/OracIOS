import { PDFDocument, StandardFonts, rgb, pushGraphicsState, popGraphicsState, rectangle, clip, endPath } from "pdf-lib";

const mm = value => value * 72 / 25.4;
const NAVY = rgb(0.02, 0.16, 0.29);
const BLUE = rgb(0, 0.28, 0.51);
const SKY = rgb(0.16, 0.56, 0.78);
const PALE = rgb(0.93, 0.97, 0.99);
const MUTED = rgb(0.23, 0.36, 0.47);
const RULE = rgb(0.70, 0.79, 0.86);
const WHITE = rgb(1, 1, 1);
const CARD_W = mm(85.60);
const CARD_H = mm(53.98);

function clean(value, font) {
  const permitted = new Set(font.getCharacterSet());
  return [...String(value || "").normalize("NFC")].map(char => permitted.has(char.codePointAt(0)) ? char : "?").join("");
}

function linesOf(value, font, size, width, maxLines) {
  const result = [];
  let remaining = clean(value, font).trim();
  while (remaining && result.length < maxLines) {
    let end = remaining.length;
    while (end > 1 && font.widthOfTextAtSize(remaining.slice(0, end), size) > width) end -= 1;
    if (end < remaining.length && result.length === maxLines - 1) {
      while (end > 1 && font.widthOfTextAtSize(remaining.slice(0, end) + "…", size) > width) end -= 1;
      result.push(remaining.slice(0, end).trimEnd() + "…");
      break;
    }
    if (end < remaining.length) {
      const space = remaining.lastIndexOf(" ", end);
      if (space > 0) end = space;
    }
    result.push(remaining.slice(0, end).trimEnd());
    remaining = remaining.slice(end).trimStart();
  }
  return result;
}

export async function buildStaffCardPdf(card) {
  const pdf = await PDFDocument.create();
  const title = "ORAC Systems | Staff ID Card";
  pdf.setTitle(title);
  pdf.setAuthor("ORAC Systems");
  const body = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const mono = await pdf.embedFont(StandardFonts.CourierBold);
  const brand = await pdf.embedPng(card.logo_data_url);
  const photo = card.photo_data_url ? await pdf.embedJpg(card.photo_data_url) : null;
  const page = pdf.addPage([mm(210), mm(297)]);
  const width = page.getWidth();
  const top = page.getHeight();
  const gap = mm(7);
  const left = (width - CARD_W * 2 - gap) / 2;
  const right = left + CARD_W + gap;
  const faceY = top - mm(115);

  function text(value, x, y, size, font = body, color = NAVY) {
    page.drawText(clean(value, font), { x, y, size, font, color });
  }
  function rect(x, y, w, h, color, borderColor) {
    page.drawRectangle({ x, y, width: w, height: h, color, borderColor, borderWidth: borderColor ? 0.6 : 0 });
  }
  function rule(x1, y1, x2, y2, color = RULE, thickness = 0.5) {
    page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, color, thickness });
  }
  function frame(x, y, label) {
    rect(x, y, CARD_W, CARD_H, WHITE, RULE);
    rect(x + 0.3, y + CARD_H - 41, CARD_W - 0.6, 40.7, PALE);
    rule(x, y + CARD_H - 41, x + CARD_W, y + CARD_H - 41, SKY, 1.6);
    page.drawImage(brand, { x: x + 10, y: y + CARD_H - 32, width: 23, height: 23 });
    text("ORAC Systems", x + 38, y + CARD_H - 21, 10, bold, BLUE);
    text("Handon Enterprises (Pvt) Ltd", x + 38, y + CARD_H - 31, 6, body, MUTED);
    text(label, x + CARD_W - 11 - bold.widthOfTextAtSize(label, 6.5), y + CARD_H - 23, 6.5, bold, BLUE);
    rect(x + 0.3, y + 0.3, CARD_W - 0.6, 22, PALE);
    rule(x, y + 23, x + CARD_W, y + 23, SKY, 1);
  }
  function addCropMarks(x, y) {
    for (const [edgeX, signX] of [[x, -1], [x + CARD_W, 1]]) {
      for (const [edgeY, signY] of [[y, -1], [y + CARD_H, 1]]) {
        rule(edgeX + signX * 2, edgeY, edgeX + signX * 7, edgeY);
        rule(edgeX, edgeY + signY * 2, edgeX, edgeY + signY * 7);
      }
    }
  }

  page.drawImage(brand, { x: left, y: top - 77, width: 39, height: 39 });
  text("ORAC Systems", left + 51, top - 55, 18, bold, BLUE);
  text("Handon Enterprises (Pvt) Ltd  /  Harare, Zimbabwe", left + 51, top - 70, 9, body, MUTED);
  rule(left, top - 92, width - left, top - 92, SKY, 1.2);
  text("Staff ID Card", left, top - 121, 19, bold);
  text("Print at Actual size (100%). Cut on the marks to separate the two faces.", left, top - 139, 9, body, MUTED);

  text("FRONT", left, faceY + CARD_H + 15, 8, bold, BLUE);
  text("BACK", right, faceY + CARD_H + 15, 8, bold, BLUE);
  frame(left, faceY, "STAFF ID CARD");
  frame(right, faceY, "CARD VERIFICATION");
  addCropMarks(left, faceY);
  addCropMarks(right, faceY);

  const portrait = { x: left + 10, y: faceY + 29, w: 56, h: 76 };
  rect(portrait.x, portrait.y, portrait.w, portrait.h, PALE, RULE);
  if (photo) {
    const box = { x: portrait.x + 1, y: portrait.y + 1, w: portrait.w - 2, h: portrait.h - 2 };
    const scale = Math.max(box.w / photo.width, box.h / photo.height);
    const w = photo.width * scale, h = photo.height * scale;
    page.pushOperators(pushGraphicsState(), rectangle(box.x, box.y, box.w, box.h), clip(), endPath());
    page.drawImage(photo, { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) * 0.65, width: w, height: h });
    page.pushOperators(popGraphicsState());
  } else {
    text("Photo not", portrait.x + 11, portrait.y + 39, 7, body, MUTED);
    text("supplied", portrait.x + 11, portrait.y + 29, 7, body, MUTED);
  }
  const detailsX = left + 76;
  const nameLines = linesOf(card.name, bold, 11.5, CARD_W - 87, 2);
  nameLines.forEach((line, index) => text(line, detailsX, faceY + 96 - index * 13, 11.5, bold));
  const jobLine = linesOf([card.role, card.trade].filter(Boolean).join(" / "), body, 7.4, CARD_W - 87, 1)[0];
  text(jobLine, detailsX, faceY + 81 - (nameLines.length - 1) * 13, 7.4, body, MUTED);
  text("ORAC STAFF ID", detailsX, faceY + 55, 6.7, bold, MUTED);
  text(card.staff_id, detailsX, faceY + 40, 13, mono, BLUE);
  text(card.card_status + (card.expires_label ? " / Expires " + card.expires_label : ""), detailsX, faceY + 28, 7, body, MUTED);
  text((card.reissue_count ? "Reissued " : "Issued ") + (card.issued_label || "—"), left + 10, faceY + 8, 7, bold);
  text("ORAC STAFF IDENTIFICATION", left + 120, faceY + 8, 6.4, bold, BLUE);

  if (card.verification_code && card.qr_rows?.length) {
    const x = right + 10, y = faceY + 32, extent = 70;
    const dim = card.qr_rows.length + 8;
    const unit = extent / dim;
    rect(x, y, extent, extent, WHITE);
    card.qr_rows.forEach((row, rowIndex) => [...row].forEach((cell, col) => {
      if (cell === "1") rect(x + (col + 4) * unit, y + (dim - rowIndex - 5) * unit, unit, unit, NAVY);
    }));
    text(card.attendance_enabled ? "Scan for attendance" : "Verify this card", right + 90, faceY + 93, 11, bold, BLUE);
    text(card.attendance_enabled ? "Open Attendance and enter your PIN." : "Administration > Verify Staff Card", right + 90, faceY + 79, 7.6);
    text("Scan the QR or enter this code:", right + 90, faceY + 67, 7.6);
    text(card.verification_code, right + 90, faceY + 53, 7.8, mono, BLUE);
    text(card.attendance_enabled ? "Admin can also verify this card." : "Result: card status only.", right + 90, faceY + 38, 7.6, body, MUTED);
  } else {
    text("Verification unavailable", right + 15, faceY + 90, 11, bold, BLUE);
    text("Ask Administration to reissue this legacy card", right + 15, faceY + 75, 8);
    text("to enable scanning.", right + 15, faceY + 62, 8);
  }
  const backLabel = card.attendance_enabled ? "Attendance requires PIN" : "Staff identification only";
  text("Return to ORAC Systems, Harare.", right + 10, faceY + 8, 6.9, bold);
  text(backLabel, right + CARD_W - 10 - body.widthOfTextAtSize(backLabel, 6.9), faceY + 8, 6.9, body, MUTED);

  const guideY = faceY - 33;
  rule(left, guideY, left + CARD_W, guideY, NAVY);
  rule(left, guideY - 3, left, guideY + 3, NAVY);
  rule(left + CARD_W, guideY - 3, left + CARD_W, guideY + 3, NAVY);
  text("85.60 mm print scale guide", left + 65, guideY - 14, 8, body, MUTED);
  return pdf.save();
}
