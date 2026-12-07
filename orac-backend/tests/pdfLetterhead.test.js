// Letterhead patch 0001: official ORAC logo on server-rendered PDFs.
// Fictional data only. Checks the asset identity, original proportions,
// PDF structure, grayscale-safe status word and the opt-out path.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { generateControlledPdf, layoutControlledDocument } from "../src/pdfGenerator.js";
import { decodePng, officialLogo, OFFICIAL_LOGO_PATH, OFFICIAL_LOGO_SHA256 } from "../src/pdfLogo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const sha = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

function model(extra = {}) {
  return {
    documentType: "quotation", documentTypeLabel: "Quotation", documentNumber: "QT-DEMO-014", status: "Approved",
    company: { name: "Orac Systems", legalName: "Handon Enterprises (Pvt) Ltd", ...(extra.company || {}) },
    headerMeta: [{ label: "Client", value: "Fictional Customer A" }],
    sections: extra.sections || [{ type: "paragraph", heading: "Scope", text: "Fictional scope for a test." }],
    controlledNote: "Controlled record - fictional test.", generatedAt: "6 Dec 2026 10:00"
  };
}

test("backend logo asset is byte-identical to the official frontend logo", () => {
  const frontend = path.resolve(here, "../../orac-ios-frontend/public/images/orac-systems-logo.png");
  assert.equal(sha(OFFICIAL_LOGO_PATH), OFFICIAL_LOGO_SHA256);
  assert.equal(sha(frontend), OFFICIAL_LOGO_SHA256);
});

test("logo decodes at its original 500 x 500 size with an alpha channel", () => {
  const img = decodePng(readFileSync(OFFICIAL_LOGO_PATH));
  assert.equal(img.width, 500);
  assert.equal(img.height, 500);
  assert.equal(img.rgb.length, 500 * 500 * 3);
  assert.equal(img.alpha.length, 500 * 500);
  assert.ok(img.alpha.some((a) => a === 0), "transparent background preserved");
});

test("decodePng refuses non-PNG input", () => {
  assert.throws(() => decodePng(Buffer.from("not a png")), /not a PNG/);
});

test("page 1 draws the logo once at original proportions; continuation pages do not", () => {
  const rows = Array.from({ length: 90 }, (_, i) => [`Line ${i + 1}`, "1", "10.00"]);
  const layout = layoutControlledDocument(model({ sections: [{ type: "table", heading: "Lines", columns: [{ label: "Item", weight: 3 }, { label: "Qty", weight: 1 }, { label: "Total", weight: 1 }], rows }] }));
  assert.ok(layout.pages.length > 1, "fixture spans pages");
  const images = layout.pages.map((p) => p.ops.filter((op) => op.type === "image"));
  assert.equal(images[0].length, 1);
  assert.equal(images[0][0].w, images[0][0].h, "square logo keeps 1:1 ratio");
  images.slice(1).forEach((list) => assert.equal(list.length, 0));
});

test("PDF embeds the logo as an RGB image with a soft mask and keeps a valid xref", () => {
  const pdf = generateControlledPdf(model()).toString("latin1");
  assert.match(pdf, /\/Subtype \/Image \/Width 500 \/Height 500 \/ColorSpace \/DeviceRGB \/BitsPerComponent 8 \/Filter \/FlateDecode \/SMask \d+ 0 R/);
  assert.match(pdf, /\/ColorSpace \/DeviceGray/);
  assert.match(pdf, /\/XObject << \/Logo \d+ 0 R >>/);
  assert.match(pdf, /46\.00 0 0 46\.00 [\d.]+ [\d.]+ cm\n\/Logo Do/);
  const startxref = Number(pdf.slice(pdf.lastIndexOf("startxref") + 9).trim().split("\n")[0]);
  assert.equal(pdf.slice(startxref, startxref + 4), "xref", "startxref offset is exact with binary streams");
  const offsets = [...pdf.matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  offsets.forEach((off, i) => assert.ok(pdf.startsWith(`${i + 1} 0 obj`, off), `object ${i + 1} offset`));
});

test("status is a written word in an outlined box (readable in grayscale)", () => {
  const pdf = generateControlledPdf(model()).toString("latin1");
  assert.match(pdf, /\(STATUS: APPROVED\) Tj/);
  assert.doesNotMatch(pdf, /0\.430 0\.760 0\.890 rg/, "old light-blue brand default is gone");
});

test("company.logo === false renders the previous text-only letterhead", () => {
  const pdf = generateControlledPdf(model({ company: { logo: false } })).toString("latin1");
  assert.doesNotMatch(pdf, /\/XObject/);
  assert.doesNotMatch(pdf, /\/Logo Do/);
});

test("officialLogo() is cached and stable", () => {
  assert.equal(officialLogo(), officialLogo());
});

// Patch 0002: table row text must sit between its own rules (staging drew the
// row baseline on the row's top edge, so the previous rule struck through it).
test("table row text stays inside its row, clear of both rules", () => {
  const rows = [["Row one", "1", "10.00"], ["Row two", "2", "20.00"], ["Row three", "3", "30.00"]];
  const layout = layoutControlledDocument(model({ sections: [{ type: "table", heading: "Lines", columns: [{ label: "Item", weight: 3 }, { label: "Qty", weight: 1 }, { label: "Total", weight: 1 }], rows }] }));
  const ops = layout.pages[0].ops;
  const rules = ops.filter((op) => op.type === "line" && op.width === 0.5).map((op) => op.y1).sort((x, y) => y - x);
  const baselines = ["Row one", "Row two", "Row three"].map((t) => ops.find((op) => op.type === "text" && op.text === t).y);
  baselines.forEach((y, i) => {
    assert.ok(y - rules[i] >= 3, `row ${i + 1} baseline is above its own bottom rule`);
    if (i > 0) assert.ok(rules[i - 1] - (y + 9.5 * 0.75) >= 2, `previous rule clears row ${i + 1} cap height`);
  });
});
