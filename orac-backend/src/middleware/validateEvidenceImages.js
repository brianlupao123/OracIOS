import sharp from "sharp";
import { decodeBase64 } from "../fileContent.js";

// Decode evidence before any handler writes it. Bound both input and decoded image size.
const evidenceRoute = /^\/(?:paper-files|dispatch_cards\/[^/]+\/worksheets|field_worksheets\/[^/]+|field_worksheets\/paper-sheet|daily_timesheets(?:\/[^/]+)?|customer-deliveries(?:\/[^/]+\/(?:verify|attachments))?|invoice-packs\/[^/]+\/(?:issued-invoice|client-email-reply)|purchase_orders\/[^/]+\/client-amendments)\/?$/;
const imageUrl = /^data:(image\/(?:png|jpeg|webp));base64,([\s\S]*)$/i;
const mimeFormat = { "image/png": "png", "image/jpeg": "jpeg", "image/webp": "webp" };
function imagesIn(value, found = []) {
  if (!value || typeof value !== "object") return found;
  const mime = String(value.mime_type || value.mimeType || "").toLowerCase();
  const raw = value.content_base64 || value.content;
  if (mimeFormat[mime] && typeof raw === "string" && !raw.startsWith("data:")) found.push([mime, raw]);
  for (const item of Object.values(value)) {
    if (typeof item === "string") {
      const match = imageUrl.exec(item);
      if (match) found.push([match[1].toLowerCase(), match[2]]);
    } else if (item && typeof item === "object") imagesIn(item, found);
  }
  return found;
}
export async function validateEvidenceImages(req, res, next) {
  if (!["POST", "PATCH", "PUT"].includes(req.method) || !evidenceRoute.test(req.path)) return next();
  try {
    for (const [mime, encoded] of imagesIn(req.body)) {
      const bytes = decodeBase64(encoded);
      if (!bytes || bytes.length > 5 * 1024 * 1024) continue; // Existing handlers report encoding and size errors.
      const image = sharp(bytes, { failOn: "warning", limitInputPixels: 20000000 });
      const info = await image.metadata();
      if (info.format !== mimeFormat[mime] || !info.width || !info.height || (info.pages || 1) > 1) throw Error("Invalid image");
      await image.raw().toBuffer();
    }
    return next();
  } catch {
    const code = req.path.includes("customer-deliveries") ? "POD_ATTACHMENT_CONTENT_INVALID" : req.path.includes("client-amendments") ? "PO_DOCUMENT_INVALID" : req.path.includes("issued-invoice") ? "INVOICE_FILE_INVALID" : "PAPER_FILE_INVALID";
    return res.status(400).json({ success: false, code, message: "This picture could not be read. Take the photo again or choose another file." });
  }
}
