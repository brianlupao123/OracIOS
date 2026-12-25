// Client-facing document presentation fixes (24 Dec 2026 document check).
// Fictional data only. Each test pins one defect seen on a generated PDF:
// overlapping text, text past the margin, raw status codes, internal ids on
// client copies, dashes in totals rows, company tax/payment fields that
// could not be saved, and quote numbers skipped after a revision.
import assert from "node:assert/strict";
import test from "node:test";
import { wrapTextToWidth, layoutControlledDocument } from "../src/pdfGenerator.js";
import { AdminCompanyProfileSchema } from "../src/schemas.js";
import {
  buildClientStatementData,
  buildPaymentReceiptData,
  buildPaymentReceiptPdfModel
} from "../src/financeSettlementDocuments.js";
import { clientPackPdfModel } from "../src/invoicePackPdf.js";
import { nextQuoteNumber } from "../src/controllers/quoteController.js";

const PAGE_RIGHT = 545; // MARGIN_X 50 + CONTENT_WIDTH 495

function model(overrides = {}) {
  return {
    documentType: "Quotation",
    documentNumber: "Q-0001",
    status: "Draft",
    company: { name: "Orac Systems", legalName: "Handon Enterprises (Pvt) Ltd" },
    sections: [],
    ...overrides
  };
}

const textOps = (layout) => layout.pages.flatMap((page) => page.ops).filter((op) => op.type === "text");

test("wrapTextToWidth keeps a long word whole by default and splits it only when asked", () => {
  assert.deepEqual(wrapTextToWidth("RCPT-2026-0001", 40, 9.5), ["RCPT-2026-0001"]);
  const pieces = wrapTextToWidth("RCPT-2026-0001", 40, 9.5, { breakLongWords: true });
  assert.ok(pieces.length > 1, "a reference wider than its column is split");
  assert.equal(pieces.join(""), "RCPT-2026-0001", "no character is lost and no space is inserted");
  assert.ok(pieces[0].endsWith("-"), "the split prefers a natural break after a hyphen");
});

test("wrapTextToWidth never joins a continuation piece to the previous line with a space", () => {
  const lines = wrapTextToWidth("Ref AB-CD-EFGHIJKLMNOPQRSTUV", 60, 9.5, { breakLongWords: true });
  assert.equal(lines.join(" ").replace(/^Ref /, "").replace(/ /g, ""), "AB-CD-EFGHIJKLMNOPQRSTUV");
  assert.ok(lines.slice(1).every((line) => !/\s/.test(line)), "pieces of one word never contain a space");
});

test("a statement reference stays whole and inside its own column", () => {
  const layout = layoutControlledDocument(model({
    sections: [{
      type: "table",
      columns: [{ label: "Date", weight: 1.2 }, { label: "Type", weight: 1 }, { label: "Reference", weight: 1 }, { label: "Invoice / PO", weight: 1.4 }, { label: "Charges", weight: 1 }, { label: "Credits", weight: 1 }, { label: "Balance", weight: 1 }],
      rows: [["2026-12-04", "Payment Receipt", "RCPT-2026-0001", "INV-2026-006 / EXN-PO-2026-4302", "-", "USD 20,000.00", "USD 17,200.00"]]
    }]
  }));
  const ops = textOps(layout);
  const reference = ops.find((op) => op.text === "RCPT-2026-0001");
  assert.ok(reference, "the receipt reference is drawn on one line");
  const nextColumn = ops.find((op) => op.text.startsWith("INV-2026-006") && Math.abs(op.y - reference.y) < 0.01);
  assert.ok(nextColumn, "the invoice column is drawn on the same line");
  // 4pt padding on each side of the column edge.
  assert.equal(wrapTextToWidth(reference.text, nextColumn.x - reference.x - 8, reference.size).length, 1, "the reference ends before the next column");
});

test("when no column has room to spare, a long reference wraps inside its column instead of overlapping", () => {
  const token = "RCPT-2026-0001-EXAMPLE-REFERENCE";
  const layout = layoutControlledDocument(model({
    sections: [{
      type: "table",
      columns: Array.from({ length: 8 }, (_, i) => ({ label: `Col ${i + 1}`, weight: 1 })),
      rows: [Array.from({ length: 8 }, () => token)]
    }]
  }));
  const ops = textOps(layout);
  const first = ops.find((op) => token.startsWith(op.text) && op.text.startsWith("RCPT"));
  assert.ok(first, "the reference is drawn");
  const pieces = ops.filter((op) => op.x === first.x && op.y <= first.y && op.y > first.y - 80);
  assert.ok(pieces.length >= 2, "the reference is drawn on more than one line");
  assert.equal(pieces.map((op) => op.text).join(""), token);
});

test("a long key-value label wraps instead of running into its value", () => {
  const layout = layoutControlledDocument(model({
    sections: [{ type: "keyvalue", items: [{ label: "Proposed Delivery / Service", value: "2026-12-19" }, { label: "Order Owner", value: "Unassigned" }] }]
  }));
  const labels = textOps(layout).filter((op) => op.text === "Proposed Delivery /" || op.text === "Service");
  assert.equal(labels.length, 2, "the label is drawn on two lines");
  assert.ok(labels[1].y < labels[0].y, "the second label line sits below the first");
});

test("a long header value wraps inside its column and never passes the right margin", () => {
  const site = "North Site > SMC Concentrator > Cyclone Cluster";
  const layout = layoutControlledDocument(model({
    headerMeta: [{ label: "Customer", value: "Example North Mining" }, { label: "Request Ref", value: "Not recorded", placeholder: true }, { label: "Site", value: site }]
  }));
  // Values are drawn at 9.5pt and labels at 8pt; the Site item is the third column.
  const siteLines = textOps(layout).filter((op) => op.size > 9 && op.x > 300 && site.includes(op.text));
  assert.ok(siteLines.length >= 2, "the site path wraps onto a second line");
  assert.equal(siteLines.map((op) => op.text).join(" "), site);
  // Measured with the renderer's own width estimate: each line fits in one
  // line of the space left between its x position and the right margin.
  assert.ok(siteLines.every((op) => wrapTextToWidth(op.text, PAGE_RIGHT - op.x, op.size).length === 1), "each line ends inside the page");
});

test("workflow status codes are shown as words in the status pill", () => {
  const layout = layoutControlledDocument(model({ status: "PO_VERIFIED" }));
  assert.ok(textOps(layout).some((op) => op.text === "STATUS: PO VERIFIED"));
  assert.ok(!textOps(layout).some((op) => op.text.includes("PO_VERIFIED")));
});

test("a totals row leaves empty cells blank instead of printing dashes", () => {
  const layout = layoutControlledDocument(model({
    sections: [{
      type: "table",
      columns: [{ label: "Type", weight: 1 }, { label: "Description", weight: 3 }, { label: "Total", weight: 1, align: "right" }],
      rows: [["Material", "Fictional ceramic lining", "$4,560.00"]],
      totalsRow: [null, "Subtotal", "$4,560.00"]
    }]
  }));
  assert.equal(textOps(layout).filter((op) => op.text === "-").length, 0);
});

test("narrow table column labels wrap inside their column", () => {
  const layout = layoutControlledDocument(model({
    sections: [{
      type: "table",
      columns: [{ label: "Worker", weight: 6 }, { label: "Signed paper", weight: 0.8 }, { label: "Total", weight: 0.6, align: "right" }],
      rows: [["Example Technician", "TS-1", "8"]]
    }]
  }));
  const ops = textOps(layout);
  assert.ok(ops.some((op) => op.text === "Signed") && ops.some((op) => op.text === "paper"), "the long label is split over two lines");
});

test("the company profile keeps ORAC's tax number and payment instructions", () => {
  const parsed = AdminCompanyProfileSchema.parse({
    tax_registration: "  TIN-EXAMPLE-0001  ",
    payment_instructions: "Example Bank, account Example Ltd, number 000000, branch Example. Quote the invoice number."
  });
  assert.equal(parsed.tax_registration, "TIN-EXAMPLE-0001");
  assert.match(parsed.payment_instructions, /Quote the invoice number/);
  assert.throws(() => AdminCompanyProfileSchema.parse({ tax_registration: "x".repeat(65) }));
});

function settlementDb() {
  return {
    users: [{ id: "u_fin", name: "Example Finance Officer", role: "Finance", is_active: true }],
    clients: [{ id: "c_ex", name: "Example Client", account_code: "EX001" }],
    quotes: [{ id: "q_ex", quote_number: "Q-0001", client_id: "c_ex", currency: "USD" }],
    purchase_orders: [{ id: "po_ex", quotation_id: "q_ex", po_reference: "EX-PO-1" }],
    dispatch_cards: [{ id: "dc_ex", quotation_id: "q_ex", purchase_order_id: "po_ex" }],
    invoices: [{ id: "inv_ex", dispatch_card_id: "dc_ex", purchase_order_id: "po_ex", invoice_number: "INV-0001", status: "Issued", total_amount: 1000, currency: "USD", issued_at: "2026-12-01T08:00:00.000Z" }],
    invoice_payments: [{ id: "pay_ex", invoice_id: "inv_ex", amount: 400, currency: "USD", payment_method: "bank_transfer", reference: "RCPT-0001", received_on: "2026-12-05", recorded_by: "u_fin" }],
    invoice_credit_notes: [{ id: "cn_record_ex", invoice_id: "inv_ex", amount: 100, currency: "USD", status: "issued", credit_note_number: "CN-0001", issued_at: "2026-12-06T08:00:00.000Z", prepared_by: "u_fin", issued_by: "u_fin" }],
    company_profile: { company_name: "Orac Systems" }
  };
}

test("the client statement lists a credit note by its number, not its record id", () => {
  const statement = buildClientStatementData(settlementDb(), "c_ex");
  const credit = statement.ledger.find((entry) => entry.entry_type === "Credit Note");
  assert.equal(credit.reference, "CN-0001");
});

test("both copies of a receipt keep the record id, because the bank reference can be reused", () => {
  const doc = buildPaymentReceiptData(settlementDb(), "pay_ex");
  const labels = (pdfModel) => pdfModel.sections.flatMap((section) => (section.items || []).map((item) => item.label));
  assert.ok(labels(buildPaymentReceiptPdfModel(doc, { clientSafe: true })).includes("Record ID"));
  assert.ok(labels(buildPaymentReceiptPdfModel(doc, { clientSafe: false })).includes("Record ID"));
});

test("the invoice evidence pack shows the hours total as a totals row", () => {
  const pdfModel = clientPackPdfModel({
    reference: "PACK-EX-0001",
    sent_at: "2026-12-20T08:00:00.000Z",
    content: {
      client: { name: "Example Client" }, site: "Example Site", quotation: { number: "Q-0001" },
      purchase_order: { reference: "EX-PO-1", amount: 1000, currency: "USD", amendments: [] },
      job_card: { number: "DC-0001" },
      time: [{ work_date: "2026-12-01", worker: "Example Technician", trade: "Boilermaker", normal: 8, ot_15: 0, ot_20: 0, total: 8, paper_reference: "TS-0001", signed_by: "Example Client Supervisor" }],
      hours: { total: 8, workers: 1, normal: 8, ot_15: 0, ot_20: 0 },
      materials: [], deliveries: []
    }
  }, "Sent", { company_name: "Orac Systems" });
  const time = pdfModel.sections.find((section) => /Approved time/.test(section.heading || ""));
  assert.equal(time.rows.length, 1, "data rows hold only the timesheet lines");
  assert.equal(time.totalsRow[0], "Total");
});

test("narrow table columns borrow width so dates, codes and one-word headings stay whole", () => {
  const layout = layoutControlledDocument(model({
    sections: [{
      type: "table",
      columns: [
        { label: "Job Card", weight: 1.3 }, { label: "Date", weight: 1.1 }, { label: "Worker", weight: 1.7 }, { label: "Trade", weight: 1.1 },
        { label: "Normal", weight: 0.7, align: "right" }, { label: "1.5", weight: 0.5, align: "right" }, { label: "2.0", weight: 0.5, align: "right" },
        { label: "Total", weight: 0.6, align: "right" }, { label: "Signed paper", weight: 1.5 }, { label: "Signed by", weight: 1.5 }
      ],
      rows: [["DC-2026-004", "2026-12-01", "Example Technician", "Boilermaker", "8", "", "", "8", "TS-EXN-0001", "Example Client Supervisor"]],
      totalsRow: ["", "Total", "", "", "8", "", "", "8", "", ""]
    }]
  }));
  const words = textOps(layout).flatMap((op) => op.text.split(" "));
  for (const whole of ["DC-2026-004", "2026-12-01", "Boilermaker", "Normal", "Total", "TS-EXN-0001", "Supervisor"]) {
    assert.ok(words.includes(whole), `${whole} is drawn whole`);
  }
});

test("a table whose words already fit keeps its weighted column widths", () => {
  const layout = layoutControlledDocument(model({
    sections: [{ type: "table", columns: [{ label: "Item", weight: 1 }, { label: "Description", weight: 3 }], rows: [["A1", "Fictional item"]] }]
  }));
  const heading = textOps(layout).find((op) => op.text === "Description");
  assert.ok(Math.abs(heading.x - (50 + 495 / 4 + 4)) < 0.01, "second column starts a quarter of the way across");
});

test("a new quote takes the next root number; revisions do not use up numbers", () => {
  assert.equal(nextQuoteNumber([]), "Q-0001");
  assert.equal(nextQuoteNumber([{ quote_number: "Q-0001" }, { quote_number: "Q-0001-R1" }, { quote_number: "Q-0001-R2" }]), "Q-0002");
  // A gap already in the records is not reused, so a number is never issued twice.
  assert.equal(nextQuoteNumber([{ quote_number: "Q-0001" }, { quote_number: "Q-0003" }]), "Q-0004");
});
