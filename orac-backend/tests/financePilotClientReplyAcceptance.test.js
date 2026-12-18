// Client invoice mail acceptance: captured draft + reply evidence + fail-closed sender. Fictional recipient.
// Live sending stays disabled; nothing here opens a network connection.
import test from "node:test";
import assert from "node:assert/strict";
import { assertVerificationSafe, draftProblems, replyEvidence, senderRecognised } from "../src/modules/payroll-delivery/clientMailAcceptance.js";

const INV = "ORAC-UAT-INV-181226";
const pdf = (n) => Buffer.from("%PDF-1.7 fictional " + n).toString("base64");
const draft = ({ attachments = 2, unsent = true, addressed = false, pdfOk = true } = {}) => (unsent ? "X-Unsent: 1\r\n" : "") +
  [addressed ? "To: test.recipient@example.invalid" : null, `Subject: Invoice ${INV} | Q-0028`, "MIME-Version: 1.0", "Content-Type: multipart/mixed; boundary=\"B\"", "", "--B", "Content-Type: text/plain", "", "Please reply with the invoice reference and your decision.",
    ...Array.from({ length: attachments }, (_, i) => ["--B", `Content-Type: application/pdf; name="a${i}.pdf"`, "Content-Transfer-Encoding: base64", `Content-Disposition: attachment; filename="a${i}.pdf"`, "", pdfOk ? pdf(i) : Buffer.from("nope").toString("base64")].join("\r\n")), "--B--", ""].filter((x) => x !== null).join("\r\n");

const db = { clients: [{ id: "c1", contact_email: "Accounts@Client.example.invalid" }], users: [
  { id: "cv", role: "Client Viewer", client_id: "c1", email: "viewer@client.example.invalid", is_active: true },
  { id: "cx", role: "Client Viewer", client_id: "c1", email: "gone@client.example.invalid", is_active: false },
  { id: "co", role: "Client Viewer", client_id: "c2", email: "other@client.example.invalid", is_active: true }] };

test("captured draft: unsent, unaddressed, invoice number in subject, PDF attachments", () => {
  assert.deepEqual(draftProblems(draft(), { invoiceNumber: INV }), []);
  const bad = [[draft({ unsent: false }), "NOT_MARKED_UNSENT"], [draft({ addressed: true }), "DRAFT_HAS_ADDRESSES"], [draft({ attachments: 1 }), "ATTACHMENTS_MISSING"],
    [draft({ pdfOk: false }), "ATTACHMENT_NOT_PDF"], [draft(), "SUBJECT_LACKS_INVOICE_NUMBER", "OTHER-INV"]];
  for (const [eml, code, inv = INV] of bad) assert.ok(draftProblems(eml, { invoiceNumber: inv }).includes(code), code);
});

test("reply from a saved client contact is accepted as evidence, with a decision", () => {
  const ok = replyEvidence(db, { clientId: "c1", sender: " accounts@client.example.invalid ", subject: `Re: Invoice ${INV}`, body: "We accept this invoice.", invoiceNumber: INV });
  assert.deepEqual([ok.accepted, ok.evidence.decision], [true, "accepted"]);
  assert.equal(replyEvidence(db, { clientId: "c1", sender: "viewer@client.example.invalid", subject: INV, body: "Disputed: wrong quantity", invoiceNumber: INV }).evidence.decision, "rejected");
});

test("fail closed: unrecognised, inactive, other-client sender; missing reference; unclear decision", () => {
  const base = { clientId: "c1", subject: `Re: ${INV}`, body: "accepted", invoiceNumber: INV };
  for (const sender of ["stranger@evil.example.invalid", "gone@client.example.invalid", "other@client.example.invalid", "", undefined]) {
    const r = replyEvidence(db, { ...base, sender });
    assert.deepEqual([r.accepted, r.code, r.evidence], [false, "CLIENT_SENDER_UNRECOGNIZED", null], String(sender));
  }
  assert.equal(senderRecognised({}, "c1", "x@y.invalid"), false);
  assert.equal(replyEvidence(db, { ...base, sender: "viewer@client.example.invalid", subject: "Re: invoice", body: "accepted" }).code, "INVOICE_REFERENCE_MISSING");
  assert.equal(replyEvidence(db, { ...base, sender: "viewer@client.example.invalid", body: "thanks, will review" }).code, "DECISION_UNCLEAR");
  assert.equal(replyEvidence(db, { ...base, sender: "viewer@client.example.invalid", body: "accepted but also disputed" }).code, "DECISION_UNCLEAR");
});

test("verification refuses live-sending settings", () => {
  assertVerificationSafe({ COMMUNICATIONS_DRY_RUN: "true" });
  assertVerificationSafe({ SMTP_HOST: "127.0.0.1" });
  for (const env of [{ ORAC_PAYSLIP_EMAIL_ENABLED: "true" }, { COMMUNICATIONS_DRY_RUN: "false" }, { SMTP_HOST: "smtp.provider.example" }]) assert.throws(() => assertVerificationSafe(env));
});
