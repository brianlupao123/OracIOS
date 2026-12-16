// Invoice pack screens: the decisions Sales, Finance and the client rely on, and what the shared evidence view shows.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  amendmentFormErrors, amendmentPayload, emptyAmendmentForm, emptyInvoiceForm, hoursText, poName, invoiceFormErrors, invoicePayload, signedPapers, sortWork
} from "../src/lib/invoicePackLogic.js";

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const typed = { ...emptyInvoiceForm("USD", "2026-12-15"), invoice_number: " IN100234 ", net_amount: "865.80", tax_amount: "134.20", total_amount: "1000.00" };
const limits = { remaining: 1000, currency: "USD" };

test("the Pastel invoice form checks the sum and the PO before it is sent", () => {
  assert.deepEqual(invoiceFormErrors(typed, limits), {});
  assert.match(invoiceFormErrors({ ...typed, tax_amount: "100" }, limits).total_amount, /must equal the total/);
  assert.match(invoiceFormErrors(typed, { ...limits, remaining: 999.99 }).total_amount, /more than what is left on the PO \(USD 999\.99\)/);
  assert.deepEqual(Object.keys(invoiceFormErrors({ ...typed, invoice_number: " ", net_amount: "1,000", tax_amount: "" }, limits)), ["invoice_number", "net_amount", "tax_amount"]);
  assert.deepEqual(invoicePayload(typed), { invoice_number: "IN100234", invoice_date: "2026-12-15", currency: "USD", net_amount: 865.8, tax_amount: 134.2, total_amount: 1000 }, "empty optional fields are left out");
});

test("an amended PO cannot be saved without the client's document", () => {
  const form = { ...emptyAmendmentForm({ reference: "PO-77" }, "2026-12-15"), new_amount: "1400", reason: "Two more days" };
  assert.deepEqual(Object.keys(amendmentFormErrors(form)), ["file"]);
  assert.deepEqual(amendmentPayload({ ...form, file: "data:application/pdf;base64,AA" }), { po_reference: "PO-77", new_amount: 1400, received_on: "2026-12-15", reason: "Two more days", document_content: "data:application/pdf;base64,AA" });
});

test("each signed paper is offered once, and overtime is written out", () => {
  const row = (paper_file_id, paper_reference) => ({ paper_file_id, paper_reference });
  assert.deepEqual(signedPapers([row("a", "Book 1 sheet 1"), row("a", "Book 1 sheet 1"), row(null, null), row("b", "Book 1 sheet 2")]), [{ id: "a", reference: "Book 1 sheet 1", rows: 2 }, { id: "b", reference: "Book 1 sheet 2", rows: 1 }]);
  assert.equal(hoursText({ normal: 8, ot_15: 0, ot_20: 0, total: 8 }), "8 h");
  assert.equal(hoursText({ normal: 8, ot_15: 2, ot_20: 0, total: 10 }), "10 h (8 normal, 2 at 1.5)");
  assert.equal(hoursText({ normal: 0, ot_15: 0, ot_20: 4, total: 4 }), "4 h (4 at 2.0)");
});

test("a PO reference is never shown as PO PO-77", () => {
  assert.deepEqual(["PO-77", "po 77", "P.O. 77", "PO77", "45001", "Power-1", ""].map(poName), ["PO-77", "po 77", "P.O. 77", "PO77", "PO 45001", "PO Power-1", "PO not recorded"]);
});

test("each role sees its own work first", () => {
  const rows = ["Invoiced", "With_Client", "Accepted", "Returned", "Ready_To_Send", "PO_Change_Waiting"].map((stage, index) => ({ stage, dispatch_number: `JOB-${index}` }));
  assert.deepEqual(sortWork(rows, "Finance").map((row) => row.stage).slice(0, 2), ["PO_Change_Waiting", "Accepted"]);
  assert.deepEqual(sortWork(rows, "Sales").map((row) => row.stage).slice(0, 2), ["Returned", "Ready_To_Send"]);
  assert.equal(sortWork(rows, "Admin").at(-1).stage, "Invoiced");
});

test("the evidence view shows the PO change, the hours and the goods, and never a rate or a cost", async () => {
  const { buildSync } = createRequire(import.meta.url)("esbuild");
  const baseDir = fileURLToPath(new URL("..", import.meta.url));
  const dir = fs.mkdtempSync(path.join(baseDir, ".orac-ssr-pack-"));
  try {
    const content = {
      site: "North shaft", job_card: { id: "dc1", number: "JOB-1" }, quotation: { number: "QT-1" },
      purchase_order: { reference: "PO-77A", amount: 1400, currency: "USD", amendments: [{ id: "am1", reference: "PO-77A", previous_reference: "PO-77", previous_amount: 1000, new_amount: 1400, approved_at: "2026-12-10T08:00:00Z", document_file_id: "pfile_1" }] },
      time: [{ timesheet_id: "ws1", work_date: "2026-12-01", worker: "Anna Example", trade: "Fitter", normal: 8, ot_15: 2, ot_20: 0, total: 10, paper_reference: "Book 1 sheet 1", signed_by: "T. Example", paper_file_id: "pfile_2" }],
      hours: { total: 10, workers: 1 }, materials: [{ description: "Grease", quantity: 2, unit: "kg" }], deliveries: [{ description: "Bearing", quantity: 4, unit: "each", delivery_number: "DN-1", proof_of_delivery: "POD-1" }]
    };
    fs.writeFileSync(path.join(dir, "in.jsx"), `import React from "react"; import { renderToStaticMarkup } from "react-dom/server";
      import InvoicePackContent from ${JSON.stringify(path.resolve("src/components/InvoicePackContent.jsx"))};
      export const html = renderToStaticMarkup(<InvoicePackContent content={${JSON.stringify(content)}} />);`);
    buildSync({
      entryPoints: [path.join(dir, "in.jsx")], outfile: path.join(dir, "out.mjs"), bundle: true, format: "esm", platform: "node", jsx: "automatic", absWorkingDir: baseDir, logLevel: "silent",
      external: ["react", "react-dom", "react/jsx-runtime", "react-router-dom", "react-dom/server"], define: { "import.meta.env": JSON.stringify({ PROD: false }) }
    });
    const { html } = await import(pathToFileURL(path.join(dir, "out.mjs")).href);
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    for (const words of ["PO-77A (USD 1,400.00)", "USD 1,000.00 changed to USD 1,400.00, PO-77 changed to PO-77A", "Open amended PO", "Approved time: 10 hours, 1 worker", "Open Book 1 sheet 1", "10 h (8 normal, 2 at 1.5)", "Signed by T. Example", "Grease: 2 kg", "Bearing: 4 each, delivery DN-1, proof POD-1"]) {
      assert.ok(text.includes(words), `${words} not in: ${text}`);
    }
    assert.doesNotMatch(text, /rate|cost/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the page still never creates an invoice, and the client panel offers accept and return only", () => {
  assert.match(read("src/pages/InvoiceReadinessPage.jsx"), /This page never creates an invoice\./);
  const client = read("src/components/ClientInvoicePacks.jsx");
  assert.match(client, /save\("accept"\)/);
  assert.match(client, /save\("return"\)/);
  assert.doesNotMatch(client, /recordInvoice|decideAmendedPo|invoicePacks\.send/);
});
