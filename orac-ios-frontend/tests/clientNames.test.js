import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { clientLabel, quotationEmailHeading } from "../src/clientNames.js";

const clients = [{ id: "c_1", name: "Fictional Mine" }, { id: "c_blank", name: "" }];

test("a client outside the person's list is described in words, never by its record code", () => {
  assert.equal(clientLabel(clients, "c_1"), "Fictional Mine");
  assert.equal(clientLabel(clients, "c_mxz1o1wn_8zn5xk"), "Client not in your list");
  assert.equal(clientLabel(clients, "c_blank"), "Client not in your list");
  assert.equal(clientLabel([], ""), "\u2014");
  assert.equal(clientLabel([], undefined), "\u2014");
});

test("a quotation email never greets the client by a record code", () => {
  const quote = { id: "q_9", quote_number: "Q-0007", client_id: "c_mxz1o1wn_8zn5xk" };
  assert.deepEqual(quotationEmailHeading(quote, clients[0]), { subject: "ORAC Quotation Q-0007 \u2014 Fictional Mine", greeting: "Dear Fictional Mine," });
  assert.deepEqual(quotationEmailHeading(quote, undefined), { subject: "ORAC Quotation Q-0007", greeting: "Dear client," });
  assert.equal(quotationEmailHeading({ ...quote, client_name: "Saved Name" }, undefined).greeting, "Dear Saved Name,");
  const page = readFileSync(new URL("../src/pages/QuotationsPage.jsx", import.meta.url), "utf8");
  assert.match(page, /quotationEmailHeading\(quote, client\)/);
  assert.match(page, /subject=\{previewHeading\?\.subject \|\| ""\}/, "the preview shows the same subject that is sent");
  assert.doesNotMatch(page, /Dear \$\{clientName/);
});
