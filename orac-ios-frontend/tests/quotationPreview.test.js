import test from "node:test";
import assert from "node:assert/strict";
import { quotationPreview, draftTaxNote } from "../src/lib/quotationPreview.js";
import { calculateQuoteBreakdown } from "../src/quoteModel.js";

const form = { tax_status: "provisional", applied_tax_rate: 0.15 };
const profile = (tax_status, applied_tax_rate, approved = true) => ({
  quotation_tax_configuration: { tax_status, applied_tax_rate, approved }
});

test("hosted drafts never default to a development rate when approval is missing", () => {
  for (const item of [null, {}, profile("taxable", 0.2, false), profile("taxable", null), profile("exempt", 0.1)]) {
    const value = quotationPreview(item, form, true);
    assert.equal(value.pending, true);
    assert.equal(value.rate, null);
    assert.equal(value.status, "unconfigured");
    assert.match(value.message, item ? /Finance/ : /Refresh/);
    assert.equal(calculateQuoteBreakdown([{ quantity: 4, unit_price: 50 }], 0, value.status, value.rate).grandTotal, 200);
  }
});

test("approved company treatment wins over stale form values", () => {
  for (const [status, rate] of [["taxable", 0.2], ["exempt", 0], ["zero-rated", 0]]) {
    const view = quotationPreview(profile(status, rate), form, true);
    assert.equal(view.approved, true);
    assert.equal(view.rate, rate);
    assert.equal(view.status, status);
    assert.equal(draftTaxNote({status:"Draft", tax_status: status, applied_tax_rate:rate}, view, false), "");
    assert.match(draftTaxNote({status:"Draft", tax_status:"unconfigured"}, view, false), /save the draft/);
  }
});

test("existing delivery recovery and issued quotes do not get new draft advice", () => {
  const view = quotationPreview({}, form, true);
  assert.equal(draftTaxNote({status:"Draft"}, view, true), "");
  assert.equal(draftTaxNote({status:"Sent"}, view, false), "");
  assert.match(draftTaxNote({status:"Draft"}, view, false), /before sending/);
  assert.equal(quotationPreview({}, form, false).status, "provisional");
});

test("an approved invoice distinguishes outstanding, paid and unavailable balances", async () => {
  const { paymentFollowUp } = await import("../src/lib/invoicePackLogic.js");
  assert.match(paymentFollowUp({ paid_amount: 5, outstanding_amount: 10 }), /remaining balance/);
  assert.match(paymentFollowUp({ paid_amount: 15, outstanding_amount: 0 }), /no outstanding balance/);
  assert.match(paymentFollowUp({ paid_amount: 0, outstanding_amount: 15 }), /when payment arrives/);
  assert.match(paymentFollowUp(null), /Check the current balance/);
  assert.match(paymentFollowUp({ outstanding_amount: null }), /Check the current balance/);
});
