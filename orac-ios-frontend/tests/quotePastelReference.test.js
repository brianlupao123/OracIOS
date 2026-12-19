// The Pastel quotation number shown and recorded beside ORAC's own number on the Quotations page.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("the quotation card shows the Pastel number under ORAC's own number and search finds either", () => {
  const page = read("src/pages/QuotationsPage.jsx");
  assert.match(page, /\{quote\.quote_number \|\| quote\.id\}<\/h2>\s*\{quote\.pastel_reference && <p data-evidence="quote-pastel-reference"[^>]*>Pastel \{quote\.pastel_reference\}<\/p>\}/);
  assert.match(page, /matchesQuery\(quote\.quote_number, quote\.pastel_reference, quote\.id, clientName\(quote\.client_id\)\)/);
});

test("only Sales and Admin are offered the form, and never on a cancelled quotation", () => {
  const page = read("src/pages/QuotationsPage.jsx");
  assert.match(page, /\{\["Sales", "Admin"\]\.includes\(user\.role\) && quote\.status !== "Cancelled" && <PastelReferenceForm quote=\{quote\} onSaved=\{load\} \/>\}/);
});

test("the form calls only the dedicated endpoint and sends nothing but the reference", () => {
  const form = read("src/components/PastelReferenceForm.jsx");
  const client = read("src/api/client.js");
  assert.match(client, /linkQuoteNumber\(id, pastelReference\) \{\s*return request\(`\/quotes\/\$\{encodeURIComponent\(id\)\}\/linked-quote-number`, \{ method: "POST", body: JSON\.stringify\(\{ pastel_reference: pastelReference \}\) \}\);/);
  assert.match(form, /quotes\.linkQuoteNumber\(quote\.id, next\)/);
  assert.doesNotMatch(form, /quote_number:|request\(/);
});
