// Official ORAC Systems letterhead logo for server-rendered PDFs.
//
// Reads the supplied PNG (assets/orac-systems-logo.png, byte-identical to
// orac-ios-frontend/public/images/orac-systems-logo.png) and converts it into
// two PDF image streams: DeviceRGB colour plus a DeviceGray soft mask for the
// alpha channel, both Flate-compressed. No new dependencies: node:zlib only.
// Supports 8-bit, non-interlaced RGBA (colour type 6) and RGB (colour type 2)
// PNGs; anything else is refused so a wrong asset fails loudly in tests rather
// than drawing a corrupt image on a customer document.
import { readFileSync } from "node:fs";
import { inflateSync, deflateSync } from "node:zlib";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";

export const OFFICIAL_LOGO_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../assets/orac-systems-logo.png");
export const OFFICIAL_LOGO_SHA256 = "4a1a1301df201b128a0e2ae75768f41bdfbd242a7bffcbbef2c6768f31a2469f";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

export function decodePng(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error("Logo is not a PNG file.");
  let offset = 8, width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("latin1", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9]; interlace = data[12];
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    offset += 12 + length;
  }
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`Unsupported logo PNG (bit depth ${bitDepth}, colour type ${colorType}, interlace ${interlace}).`);
  }
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length !== height * (stride + 1)) throw new Error("Logo PNG data length does not match its header.");
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? pixels[dst + x - channels] : 0;
      const up = y > 0 ? pixels[dst - stride + x] : 0;
      const upLeft = y > 0 && x >= channels ? pixels[dst - stride + x - channels] : 0;
      const value = raw[src + x];
      let out;
      if (filter === 0) out = value;
      else if (filter === 1) out = value + left;
      else if (filter === 2) out = value + up;
      else if (filter === 3) out = value + ((left + up) >> 1);
      else if (filter === 4) out = value + paeth(left, up, upLeft);
      else throw new Error(`Unknown PNG filter ${filter}.`);
      pixels[dst + x] = out & 0xff;
    }
  }
  const rgb = Buffer.alloc(width * height * 3);
  const alpha = channels === 4 ? Buffer.alloc(width * height) : null;
  for (let i = 0; i < width * height; i += 1) {
    rgb[i * 3] = pixels[i * channels];
    rgb[i * 3 + 1] = pixels[i * channels + 1];
    rgb[i * 3 + 2] = pixels[i * channels + 2];
    if (alpha) alpha[i] = pixels[i * channels + 3];
  }
  return { width, height, rgb, alpha };
}

// Returns { width, height, rgbStream, alphaStream|null } with Flate-compressed
// bytes ready for /Filter /FlateDecode image XObjects.
export function pdfImageFromPng(buffer) {
  const { width, height, rgb, alpha } = decodePng(buffer);
  return { width, height, rgbStream: deflateSync(rgb), alphaStream: alpha ? deflateSync(alpha) : null };
}

let cached;
export function officialLogo() {
  if (cached === undefined) {
    try {
      const bytes = readFileSync(OFFICIAL_LOGO_PATH);
      const sha = createHash("sha256").update(bytes).digest("hex");
      cached = sha === OFFICIAL_LOGO_SHA256 ? pdfImageFromPng(bytes) : null; // never draw an unapproved asset
    } catch {
      cached = null; // missing asset: documents still render, text-only, as before
    }
  }
  return cached;
}
