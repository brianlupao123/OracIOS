// Does an uploaded file hold what its type says? One check for every signed paper, amended PO, invoice and proof of
// delivery. The declared type alone proves nothing: text renamed to .jpg, or a file cut off while it was sent, would be
// stored as evidence that nobody can open.

const PNG_START = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_END = Buffer.from([0xff, 0xd9]);
const text = (bytes, from, to) => bytes.toString("latin1", from, to);

// Each type must start correctly and be complete.
const COMPLETE = {
  "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff && b.includes(JPEG_END, 4),
  "image/png": (b) => b.subarray(0, 8).equals(PNG_START) && text(b, 12, 16) === "IHDR" && b.includes("IEND", 16),
  "image/webp": (b) => b.length > 20 && text(b, 0, 4) === "RIFF" && text(b, 8, 12) === "WEBP" && b.readUInt32LE(4) + 8 <= b.length,
  "application/pdf": (b) => text(b, 0, 5) === "%PDF-" && b.includes("%%EOF", 5)
};

export const holdsType = (mime, bytes) => Boolean(COMPLETE[mime]?.(bytes));

/** The bytes, or null when the text is not complete base64. Buffer.from alone drops bad characters without an error. */
export function decodeBase64(value) {
  const encoded = String(value ?? "").replace(/\s+/g, "");
  if (!encoded || encoded.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
  return Buffer.from(encoded, "base64");
}
