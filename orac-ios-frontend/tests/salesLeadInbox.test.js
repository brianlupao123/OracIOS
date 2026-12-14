// Sales finds the exact website request a customer quotes, and a technical survey booking stays visibly separate
// from a general enquiry. Fictional data only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { leadReference, leadSearchFields, leadTypeLabel, newestLeadsFirst } from "../src/lib/leadInbox.js";

const contactLead = { id: "lead_mxn92nel_710kh7", company_name: "Fictional Mining Co (Rehearsal)", contact_name: "Rudo Fictional-Buyer",
  service_need: "Fictional rehearsal: quote conveyor idlers", urgency: "standard", status: "New", created_at: "2026-12-14T10:29:49.000Z" };
const surveyLead = { id: "lead_survey_1", company_name: "Fictional Mining Co (Rehearsal)", contact_name: "Rudo Fictional-Buyer",
  service_need: "Site survey: Conveyor audit. Requested slot: 2026-12-16 09:00 (Zimbabwe time).", enquiry_type: "survey",
  website_reference: "A1B2C3D4", booking_reference: "A1B2C3D4", urgency: "standard", status: "New", created_at: "2026-12-14T10:40:00.000Z" };

test("the customer's reference is the one shown and searched: lead id for an enquiry, website reference for a survey", () => {
  assert.equal(leadReference(contactLead), "lead_mxn92nel_710kh7");
  assert.equal(leadReference(surveyLead), "A1B2C3D4");
  assert.ok(leadSearchFields(contactLead).includes("lead_mxn92nel_710kh7"));
  assert.ok(leadSearchFields(surveyLead).includes("A1B2C3D4"));
  assert.ok(leadSearchFields(contactLead).includes("Rudo Fictional-Buyer"));
});

test("a technical survey request is labelled apart from enquiries, quotes and emergencies", () => {
  assert.equal(leadTypeLabel(surveyLead), "Technical survey request");
  assert.equal(leadTypeLabel(contactLead), "Enquiry");
  assert.equal(leadTypeLabel({ urgency: "urgent" }), "Urgent enquiry");
  assert.equal(leadTypeLabel({ enquiry_type: "emergency" }), "Emergency call-out");
  assert.equal(leadTypeLabel({ enquiry_type: "quote" }), "Quote request");
  assert.equal(leadTypeLabel({ enquiry_type: "contact" }), "General enquiry");
});

test("newest requests come first and the input list is not changed", () => {
  const list = [contactLead, surveyLead];
  assert.deepEqual(newestLeadsFirst(list).map((l) => l.id), ["lead_survey_1", "lead_mxn92nel_710kh7"]);
  assert.deepEqual(list.map((l) => l.id), ["lead_mxn92nel_710kh7", "lead_survey_1"]);
});

test("the Ready to quote list shows type, reference, contact and received time, and searches them", () => {
  const page = readFileSync(new URL("../src/pages/QuotationsPage.jsx", import.meta.url), "utf8");
  assert.match(page, /newestLeadsFirst\(openLeads\)\.filter\(\(lead\) => matchesQuery\(clientName\(lead\.client_id\), \.\.\.leadSearchFields\(lead\)\)\)/);
  assert.match(page, /data-testid="lead-type">\{leadTypeLabel\(lead\)\}/);
  assert.match(page, /Ref <span className="font-mono">\{leadReference\(lead\)\}<\/span>/);
  assert.match(page, /Received \$\{formatDateTime\(lead\.created_at\)\}/);
  assert.match(page, /Search by client, contact, reference or work requested/);
});
