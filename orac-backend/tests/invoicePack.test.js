// The Sales-to-Finance handoff through the real router and sign-in tokens: evidence pack, client answer, amended PO,
// the recorded Pastel invoice, receipts, and who may do each step. Fictional data only.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { createStore, normalizeDb } from "../src/store.js";
import { persistenceMiddleware } from "../src/persistenceMiddleware.js";
import { createScopedJsonParser } from "../src/middleware/jsonBodyLimit.js";
import { generateToken } from "../src/middleware/auth.js";
import { exportInvoicesCsv } from "../src/exporter.js";
import { buildFinanceOpenOrders } from "../src/financeOpenOrders.js";
import apiRouter from "../src/router.js";

const PDF = (text) => `data:application/pdf;base64,${Buffer.from(`%PDF-1.4 ${text} %%EOF`).toString("base64")}`;
const person = (id, role, extra = {}) => ({ id, name: id.slice(2), email: `${id}@fx.test`, role, is_active: true, ...extra });
const sheet = (id, dispatch_card_id, worker, normal, extra = {}) => ({
  id, dispatch_card_id, technician_id: worker, worker_name: worker.slice(2), worker_category: "Fitter", work_date: "2026-12-01", activity: "Pump overhaul",
  timesheet_version: 2, hours_breakdown: { normal, ot_15: 0, ot_20: 0 }, hours: normal, status: "Supervisor_Approved", approved_by: "u_super", approved_at: "2026-12-02T08:00:00Z", submitted_by: "u_sales",
  source: "paper_entry", paper_entry: { client_paper_reference: "Book 1 sheet 1", signatory_name_on_paper: "T. Example" }, paper_file_id: "pfile_sheet", client_acknowledgement: { signer_name: "T. Example", acknowledged_at: "2026-12-01T16:00:00Z" },
  materials_used: [], created_by: "u_sales", created_at: "2026-12-01T15:00:00Z", ...extra
});

function fixture() {
  return normalizeDb({
    users: [person("u_sales", "Sales"), person("u_sales2", "Sales"), person("u_admin", "Admin"), person("u_fin", "Finance"), person("u_fin2", "Finance"), person("u_super", "Supervisor"), person("u_ops", "Operations"),
      person("u_mgmt", "Management"), person("u_hr", "Human Resources"), person("u_client", "Client Viewer", { client_id: "c1" }), person("u_client2", "Client Viewer", { client_id: "c2" }), person("u_anna", "Technician"), person("u_ben", "Technician")],
    clients: [{ id: "c1", name: "Fictional Mine", primary_sales_owner_id: "u_sales" }, { id: "c2", name: "Other Mine", primary_sales_owner_id: "u_sales2" }],
    quotes: [
      { id: "q1", client_id: "c1", quote_number: "QT-1", status: "Field_Dispatch", prepared_by: "u_sales", total_amount: 1000, currency: "USD" },
      { id: "q2", client_id: "c1", quote_number: "QT-2", status: "Field_Dispatch", prepared_by: "u_sales", total_amount: 500, currency: "USD" }
    ],
    quote_lines: [
      { id: "ql1", quotation_id: "q1", description: "Pump overhaul", item_type: "service", quantity: 1, unit_price: 1000, line_total: 1000 },
      { id: "ql2", quotation_id: "q2", description: "Bearing", item_type: "supply", pricing_basis: "supply", quantity: 10, unit_price: 50, line_total: 500, unit_of_measure: "each" }
    ],
    purchase_orders: [
      { id: "po1", quotation_id: "q1", client_id: "c1", po_reference: "PO-77", po_amount: 1000, currency: "USD", status: "verified", verified_by: "u_fin" },
      { id: "po2", quotation_id: "q2", client_id: "c1", po_reference: "PO-78", po_amount: 500, currency: "USD", status: "verified", verified_by: "u_fin" }
    ],
    dispatch_cards: [
      { id: "dc1", dispatch_number: "JOB-1", quotation_id: "q1", purchase_order_id: "po1", supervisor_id: "u_super", assigned_technician_ids: ["u_anna", "u_ben"], status: "active" },
      { id: "dc2", dispatch_number: "JOB-2", quotation_id: "q2", purchase_order_id: "po2", supervisor_id: "u_super", assigned_technician_ids: [], status: "active" }
    ],
    field_worksheets: [
      sheet("ws1", "dc1", "u_anna", 8, { materials_used: [{ description: "Grease", quantity: 2, unit: "kg" }] }), sheet("ws2", "dc1", "u_ben", 6)
    ],
    paper_files: [{ id: "pfile_sheet", client_id: "c1", filename: "s.pdf", mime_type: "application/pdf", size_bytes: 1, sha256: "x", uploaded_by: "u_sales" }]
  }, { seedDemoRecords: false });
}

const servers = [];
after(() => Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve)))));

async function start(change = () => {}) {
  const store = createStore(join(mkdtempSync(join(tmpdir(), "orac-pack-")), "db.json"));
  const seeded = fixture();
  change(seeded);
  const { release } = await store.read();
  store.write(seeded, release);
  const app = express();
  app.use(createScopedJsonParser());
  app.use("/api", persistenceMiddleware(store));
  app.use("/api", apiRouter);
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ success: false, message: err.message }));
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  servers.push(server);
  const role = Object.fromEntries(seeded.users.map((user) => [user.id, user.role]));
  const call = async (method, id, path, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method, headers: { Authorization: `Bearer ${generateToken({ id, email: `${id}@fx.test`, role: role[id], is_active: true })}`, "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const bytes = Buffer.from(await res.arrayBuffer());
    const json = (res.headers.get("content-type") || "").includes("json") ? JSON.parse(bytes.toString()) : null;
    return { status: res.status, json, data: json?.data, code: json?.code, message: json?.message, bytes };
  };
  const saved = async () => { const { db, release: free } = await store.read({ lock: false }); await store.release(free); return db; };
  return { get: (id, path) => call("GET", id, path), post: (id, path, body = {}) => call("POST", id, path, body), saved, store };
}

const send = (over = {}) => ({ client_request_id: randomUUID(), ...over });
const answer = (decision, comment) => ({ decision, signer_name: "T. Example", signer_role: "Engineer", ...(comment ? { comment } : {}) });
const pastel = (over = {}) => ({ invoice_number: "IN100234", invoice_date: "2026-12-10", currency: "USD", net_amount: 865.8, tax_amount: 134.2, total_amount: 1000, ...over });
const amended = (over = {}) => ({ po_reference: "PO-77A", new_amount: 1400, received_on: "2026-12-09", reason: "Client added two days", document_content: PDF("amended PO".padEnd(2 * 1024 * 1024)), filename: "PO-77A.pdf", ...over });

test("Sales sends the evidence, the client returns it, the corrected pack is accepted, and Finance records the Pastel invoice", async () => {
  const app = await start();
  const ready = (await app.get("u_sales", "/dispatch_cards/dc1/invoice-pack")).data;
  assert.deepEqual([ready.problems, ready.can.send, ready.can.record_invoice], [[], true, false]);
  assert.deepEqual([ready.content.hours.total, ready.content.hours.workers, ready.content.purchase_order.reference], [14, 2, "PO-77"]);
  assert.deepEqual(ready.content.materials, [{ from: "Timesheet", date: "2026-12-01", description: "Grease", quantity: 2, unit: "kg" }]);
  assert.equal((await app.get("u_fin", "/paper-files/pfile_sheet")).status, 404, "Finance cannot open the sheet before it is in a pack");

  const stage = async (id = "u_sales") => (await app.get(id, "/invoice-packs")).data.find((row) => row.id === "dc1")?.stage;
  assert.equal(await stage(), "Ready_To_Send");
  assert.equal(await stage("u_sales2"), undefined, "another Sales person's work is not listed");
  for (const id of ["u_client", "u_ops", "u_super", "u_hr", "u_anna"]) assert.equal((await app.get(id, "/invoice-packs")).status, 403, id);
  for (const list of ["invoice_packs", "po_amendment_requests", "paper_files"]) assert.equal((await app.get("u_admin", `/${list}`)).status, 404, `${list} has no open list`);
  const body = send({ note: "December work" });
  const first = await app.post("u_sales", "/dispatch_cards/dc1/invoice-pack", body);
  assert.deepEqual([first.status, first.data.reference, first.data.status], [201, "JOB-1-P1", "With_Client"]);
  assert.equal((await app.post("u_sales", "/dispatch_cards/dc1/invoice-pack", body)).data.id, first.data.id, "the same tap again");
  assert.equal((await app.post("u_sales", "/dispatch_cards/dc1/invoice-pack", send())).code, "PACK_ALREADY_SENT");
  assert.equal((await app.saved()).invoice_packs.length, 1);

  assert.equal((await app.get("u_client2", "/client/invoice-packs")).data.length, 0, "another client sees nothing");
  assert.equal((await app.post("u_client2", `/client/invoice-packs/${first.data.id}/decision`, answer("accept"))).status, 404);
  const seen = (await app.get("u_client", "/client/invoice-packs")).data;
  assert.equal(seen.length, 1);
  assert.equal(JSON.stringify(seen).includes("u_sales"), false, "no internal account ids");
  assert.equal((await app.post("u_client", `/client/invoice-packs/${first.data.id}/decision`, answer("return"))).status, 400, "a return needs a reason");
  assert.equal((await app.post("u_client", `/client/invoice-packs/${first.data.id}/decision`, answer("return", "Ben worked 6 hours, please add the job reference"))).data.status, "Returned");
  assert.equal((await app.post("u_fin", `/invoice-packs/${first.data.id}/issued-invoice`, pastel())).code, "PACK_NOT_ACCEPTED");
  assert.equal(await stage(), "Returned");

  const second = await app.post("u_sales", "/dispatch_cards/dc1/invoice-pack", send({ note: "Reference added" }));
  assert.deepEqual([second.data.version, second.data.status], [2, "With_Client"]);
  assert.equal((await app.post("u_client", `/client/invoice-packs/${second.data.id}/decision`, answer("accept"))).data.status, "Accepted");
  assert.equal((await app.get("u_fin", "/dispatch_cards/dc1/invoice-pack")).data.can.record_invoice, true);
  assert.equal(await stage("u_fin"), "Accepted");

  for (const id of ["u_sales", "u_ops", "u_super", "u_mgmt", "u_hr", "u_client", "u_anna"]) assert.equal((await app.post(id, `/invoice-packs/${second.data.id}/issued-invoice`, pastel())).status, 403, id);
  const recorded = await app.post("u_fin", `/invoice-packs/${second.data.id}/issued-invoice`, pastel({ file_content: PDF("invoice".padEnd(2 * 1024 * 1024)), filename: "IN100234.pdf" }));
  assert.equal(recorded.status, 201, recorded.message);
  assert.deepEqual([recorded.data.invoice_number, recorded.data.source, recorded.data.total_amount, recorded.data.settlement.outstanding_amount], ["IN100234", "pastel", 1000, 1000]);
  assert.equal((await app.post("u_fin", `/invoice-packs/${second.data.id}/issued-invoice`, pastel())).data.id, recorded.data.id, "a repeated save adds nothing");

  const db = await app.saved();
  assert.equal(db.invoices.length, 1);
  assert.equal(db.quotes[0].status, "Invoiced");
  for (const action of ["INVOICE_PACK_SENT", "INVOICE_PACK_RETURNED", "INVOICE_PACK_ACCEPTED", "PASTEL_INVOICE_RECORDED"]) assert.ok(db.audit_logs.some((entry) => entry.action === action), action);
  const returned = db.notifications.filter((item) => item.title === "Client returned an invoice pack");
  assert.ok(returned.some((item) => item.user_id === "u_sales"), "Sales is told why it came back");
  assert.equal(await stage(), "Invoiced");
  const toClient = db.notifications.filter((item) => item.client_id === "c1");
  assert.deepEqual(toClient.map((item) => item.title), ["Work to check before invoicing", "Work to check before invoicing", "New invoice"]);

  // The client sees the Pastel number, and opens the Pastel copy. ORAC never prints its own version of it.
  const [clientView] = (await app.get("u_client", "/client/invoice-packs")).data.filter((pack) => pack.version === 2);
  assert.deepEqual([clientView.status, clientView.invoice.invoice_number], ["Invoiced", "IN100234"]);
  assert.equal((await app.get("u_client", `/paper-files/${clientView.invoice.file_id}`)).status, 200);
  assert.equal((await app.get("u_client2", `/paper-files/${clientView.invoice.file_id}`)).status, 404);
  assert.equal((await app.get("u_fin", `/documents/invoices/${recorded.data.id}.pdf`)).code, "PASTEL_INVOICE");
  assert.equal((await app.get("u_client", `/documents/invoice-packs/${second.data.id}.pdf`)).bytes.subarray(0, 5).toString(), "%PDF-");
  assert.equal((await app.get("u_client2", `/documents/invoice-packs/${second.data.id}.pdf`)).status, 404);

  // It is never sent back to Pastel.
  assert.equal(exportInvoicesCsv(db).includes("IN100234"), false);
});

test("receipts, part payments and a voided Pastel number use the existing invoice controls", async () => {
  const app = await start();
  const pack = (await app.post("u_sales", "/dispatch_cards/dc1/invoice-pack", send())).data;
  await app.post("u_client", `/client/invoice-packs/${pack.id}/decision`, answer("accept"));
  const wrong = (await app.post("u_fin", `/invoice-packs/${pack.id}/issued-invoice`, pastel({ invoice_number: "IN999" }))).data;
  assert.equal((await app.post("u_fin", `/invoices/${wrong.id}/void`, { reason: "Wrong number typed" })).status, 200);
  assert.equal((await app.get("u_fin", "/dispatch_cards/dc1/invoice-pack")).data.can.record_invoice, true, "the accepted pack can be used again");
  const invoice = (await app.post("u_fin", `/invoice-packs/${pack.id}/issued-invoice`, pastel())).data;
  const pay = (amount) => app.post("u_fin", `/invoices/${invoice.id}/payments`, { amount, payment_method: "bank_transfer", reference: `RCPT-${amount}`, received_on: "2026-12-12" });
  assert.equal((await pay(400)).status, 201);
  assert.equal((await pay(700)).code, "PAYMENT_EXCEEDS_OUTSTANDING");
  const viewResponse = await app.get("u_sales", "/dispatch_cards/dc1/invoice-pack");
  assert.equal(viewResponse.status, 200, JSON.stringify(viewResponse));
  const view = viewResponse.data;
  assert.deepEqual([view.invoice.settlement.paid_amount, view.invoice.settlement.outstanding_amount, view.can.send], [400, 600, false]);
  const order = buildFinanceOpenOrders(await app.saved(), {}).orders.find((item) => item.order_id === "q1");
  assert.deepEqual(order.invoices.filter((item) => item.status !== "voided").map((item) => [item.invoice_number, item.net_amount]), [["IN100234", 865.8]], "the open order shows the amount before tax");
});

test("an amended PO needs the client's document and a second person before it changes the amount", async () => {
  const app = await start();
  const pack = (await app.post("u_sales", "/dispatch_cards/dc1/invoice-pack", send())).data;
  await app.post("u_client", `/client/invoice-packs/${pack.id}/decision`, answer("accept"));
  const over = pastel({ net_amount: 1212.12, tax_amount: 187.88, total_amount: 1400 });
  assert.match((await app.post("u_fin", `/invoice-packs/${pack.id}/issued-invoice`, over)).message, /more than what is left on PO-77 \(USD 1000\.00\)/);

  assert.equal((await app.post("u_sales", "/purchase_orders/po1/client-amendments", amended({ document_content: undefined }))).status, 400, "no document");
  assert.equal((await app.post("u_sales2", "/purchase_orders/po1/client-amendments", amended())).status, 404, "another Sales person's client");
  assert.equal((await app.post("u_sales", "/purchase_orders/po1/client-amendments", amended({ po_reference: "PO-78" }))).code, "DUPLICATE_PO_REFERENCE");
  const request = await app.post("u_sales", "/purchase_orders/po1/client-amendments", amended());
  assert.equal(request.status, 201, request.message);
  assert.equal((await app.saved()).purchase_orders[0].po_amount, 1000, "nothing changes until it is approved");
  assert.equal((await app.post("u_sales", "/dispatch_cards/dc1/invoice-pack", send())).json.problems[0].code, "PO_AMENDMENT_WAITING");
  assert.equal((await app.get("u_fin", `/paper-files/${request.data.document_file_id}`)).status, 200, "Finance reads the client's document");

  const decide = (id, body) => app.post(id, `/po-amendment-requests/${request.data.id}/decision`, body);
  assert.equal((await decide("u_sales", { decision: "approve" })).status, 403);
  assert.equal((await decide("u_fin", { decision: "approve" })).code, "PO_AMENDMENT_SECOND_PERSON", "the person who verified the original PO");
  assert.equal((await decide("u_fin2", { decision: "reject" })).code, "REASON_REQUIRED");
  assert.equal((await decide("u_fin2", { decision: "approve" })).status, 200);
  const db = await app.saved();
  assert.deepEqual([db.purchase_orders[0].po_amount, db.purchase_orders[0].po_reference, db.po_amendments[0].previous_reference], [1400, "PO-77A", "PO-77"]);

  // The client accepted the old PO, so the pack goes back with the new one before it is invoiced.
  assert.equal((await app.post("u_fin", `/invoice-packs/${pack.id}/issued-invoice`, over)).code, "PACK_CHANGED");
  const next = (await app.post("u_sales", "/dispatch_cards/dc1/invoice-pack", send())).data;
  assert.deepEqual([next.version, next.content.purchase_order.amendments[0].previous_amount, next.content.purchase_order.amount], [2, 1000, 1400]);
  assert.equal((await app.post("u_client", `/client/invoice-packs/${pack.id}/decision`, answer("return", "late"))).code, "PACK_CLOSED");
  await app.post("u_client", `/client/invoice-packs/${next.id}/decision`, answer("accept"));
  assert.equal((await app.post("u_fin", `/invoice-packs/${next.id}/issued-invoice`, over)).status, 201);
  // Finance's open orders follow the amended PO, so an invoice inside it is not reported as overbilled.
  const order = buildFinanceOpenOrders(await app.saved(), {}).orders.find((item) => item.order_id === "q1");
  assert.deepEqual([order.approved_net_amount, order.issued_net_amount, order.remaining_net_amount, order.billing_status], [1400, 1212.12, 187.88, "partially_billed"]);
});

test("a pack is held back while the PO or any Timesheet is unfinished, and the reason is in plain words", async () => {
  const app = await start((db) => {
    db.field_worksheets[1].status = "Submitted"; db.field_worksheets[1].approved_by = null;
    db.purchase_orders[0].status = "pending";
  });
  const view = (await app.get("u_sales", "/dispatch_cards/dc1/invoice-pack")).data;
  assert.equal(view.can.send, false);
  assert.deepEqual(view.problems.map((item) => item.message), ["The client's PO has not been verified.", "1 Timesheet is waiting for the client."]);
  assert.equal((await app.post("u_sales", "/dispatch_cards/dc1/invoice-pack", send())).code, "PACK_NOT_READY");
  assert.equal((await app.get("u_sales2", "/dispatch_cards/dc1/invoice-pack")).status, 404, "outside this Sales person's clients");
  for (const id of ["u_ops", "u_super", "u_hr", "u_anna", "u_client"]) assert.equal((await app.get(id, "/dispatch_cards/dc1/invoice-pack")).status, 403, id);
});

test("the Pastel figures must add up, use a new number and fit the PO, and the sender cannot also invoice", async () => {
  const app = await start((db) => { db.invoices.push({ id: "inv_old", invoice_number: "IN5", status: "sent", total_amount: 10, dispatch_card_id: "other", purchase_order_id: "other" }); });
  const pack = (await app.post("u_admin", "/dispatch_cards/dc1/invoice-pack", send())).data;
  await app.post("u_client", `/client/invoice-packs/${pack.id}/decision`, answer("accept"));
  const refuse = async (over, words) => assert.match((await app.post("u_fin", `/invoice-packs/${pack.id}/issued-invoice`, pastel(over))).message, words);
  await refuse({ tax_amount: 100 }, /must equal the invoice total/);
  await refuse({ invoice_number: " in5 " }, /already recorded/);
  await refuse({ currency: "zwg" }, /The PO is in USD, but this invoice is in ZWG/);
  await refuse({ invoice_date: "2999-01-01" }, /in the future/);
  assert.equal((await app.post("u_admin", `/invoice-packs/${pack.id}/issued-invoice`, pastel())).code, "INVOICE_SECOND_PERSON");
  assert.equal((await app.saved()).invoices.length, 1);
});

test("goods delivered in two parts are billed once each, and the Job Card closes when all are billed", async () => {
  const delivery = (id, quantity) => ({ id, quotation_id: "q2", purchase_order_id: "po2", dispatch_card_id: "dc2", delivery_number: `DN-${id}`, status: "verified", verified: true, proof_of_delivery_ref: `POD-${id}`, verified_at: `2026-12-0${quantity}T08:00:00Z`, lines: [{ quote_line_id: "ql2", delivered_quantity: quantity, status: "verified" }] });
  const app = await start((db) => { db.customer_deliveries.push(delivery("d1", 4)); });
  const bill = async (invoice_number, total_amount) => {
    const sent = await app.post("u_sales", "/dispatch_cards/dc2/invoice-pack", send());
    assert.equal(sent.status, 201, JSON.stringify(sent.json));
    await app.post("u_client", `/client/invoice-packs/${sent.data.id}/decision`, answer("accept"));
    assert.equal((await app.post("u_fin", `/invoice-packs/${sent.data.id}/issued-invoice`, pastel({ invoice_number, net_amount: total_amount, tax_amount: 0, total_amount }))).status, 201);
    return sent.data.content;
  };
  const first = await bill("IN1", 200);
  assert.deepEqual([first.time, first.deliveries.map((item) => [item.quantity, item.proof_of_delivery])], [[], [[4, "POD-d1"]]], "no attendance is needed for goods");
  const readinessResponse = await app.get("u_sales", "/dispatch_cards/dc2/invoice-pack");
  assert.equal(readinessResponse.status, 200, JSON.stringify(readinessResponse));
  assert.deepEqual(readinessResponse.data.problems.map((item) => item.message), ["The rest of this order has not been delivered and confirmed yet."]);
  assert.equal((await app.saved()).quotes[1].status, "Field_Dispatch");

  const { db, release } = await app.store.read();
  db.customer_deliveries.push(delivery("d2", 6));
  await app.store.write(db, release);
  const second = await bill("IN2", 300);
  assert.deepEqual(second.deliveries.map((item) => [item.quantity, item.proof_of_delivery]), [[6, "POD-d2"]]);
  assert.equal((await app.saved()).quotes[1].status, "Invoiced");
  assert.equal((await app.get("u_sales", "/dispatch_cards/dc2/invoice-pack")).data.problems[0].code, "ALREADY_INVOICED");
});

test("client invoice packs require the job grant when Batch C is enabled", async (t) => {
  const previous = process.env.ORAC_BATCH_C_ENABLED;
  process.env.ORAC_BATCH_C_ENABLED = "enabled";
  t.after(() => { if (previous === undefined) delete process.env.ORAC_BATCH_C_ENABLED; else process.env.ORAC_BATCH_C_ENABLED = previous; });
  const app = await start(db => db.dispatch_card_grants.push({ id: "grant2", user_id: "u_client", client_id: "c1", dispatch_card_id: "dc2", status: "active", grant_start: "2020-01-01", grant_end: "2099-01-01" }));
  const pack = (await app.post("u_sales", "/dispatch_cards/dc1/invoice-pack", send())).data;
  assert.ok(pack?.id);
  assert.equal((await app.get("u_client", "/client/invoice-packs")).data.some(p => p.id === pack.id), false);
  assert.equal((await app.get("u_client", "/documents/invoice-packs/" + pack.id + ".pdf")).status, 404);
  assert.equal((await app.post("u_client", "/client/invoice-packs/" + pack.id + "/decision", answer("accept"))).status, 404);
  assert.equal((await app.saved()).invoice_packs[0].status, pack.status);
});

test("signed paper authorises invoicing, then Sales records delivery and the client approves payment", async () => {
  const app = await start();
  const pack = await app.post("u_sales", "/dispatch_cards/dc1/invoice-pack", send({ signed_paper_authorisation: true }));
  assert.deepEqual([pack.status, pack.data.status, pack.data.client_decision], [201, "Approved_To_Invoice", null]);
  assert.equal((await app.get("u_client", "/client/invoice-packs")).data.length, 0);
  assert.equal((await app.get("u_client", "/documents/invoice-packs/" + pack.data.id + ".pdf")).status, 404);
  const path = "/invoice-packs/" + pack.data.id;
  assert.equal((await app.post("u_client", "/client" + path + "/decision", answer("accept"))).code, "PACK_NOT_FOUND");
  assert.equal((await app.post("u_fin", path + "/issued-invoice", pastel())).code, "INVOICE_FILE_REQUIRED");
  assert.equal((await app.post("u_fin", path + "/issued-invoice", pastel({ file_content: PDF("invoice"), filename: "invoice.pdf" }))).status, 201);
  const invoiceFile = (await app.saved()).invoices[0].invoice_file_id;
  assert.equal((await app.get("u_client", "/paper-files/" + invoiceFile)).status, 404);
  assert.equal((await app.get("u_client", "/client/invoice-packs")).data.length, 0);
  assert.equal((await app.post("u_sales2", path + "/record-sent", { sent_reference: "Email 15 Dec" })).status, 404);
  assert.equal((await app.post("u_sales", path + "/record-sent", { sent_reference: "Email 15 Dec" })).data.status, "With_Client");
  assert.equal((await app.get("u_client", "/paper-files/" + invoiceFile)).status, 200);
  assert.equal((await app.post("u_client", "/client" + path + "/decision", answer("accept"))).data.status, "Payment_Approved");
});

test("Sales can prepare invoice email attachments and record only evidenced replies from saved client contacts", async (t) => {
  const previousEnv = { ...process.env };
  process.env.CONTROLLED_RECIPIENT_ALLOWLIST = "accounts@fictional-mine.org";
  process.env.COMMUNICATIONS_DRY_RUN = "true";
  process.env.ORAC_INVOICE_EMAIL_ENABLED = "true";
  t.after(() => { process.env = previousEnv; });
  const signedBytes = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01, 0xff, 0xd9]);
  const signedHash = createHash("sha256").update(signedBytes).digest("hex");
  const app = await start(db => {
    db.clients[0].email = "accounts@fictional-mine.org";
    Object.assign(db.paper_files[0], { filename: "signed-sheet.jpg", mime_type: "image/jpeg", sha256: signedHash, content_base64: signedBytes.toString("base64"), size_bytes: signedBytes.length });
  });
  const created = await app.post("u_sales", "/dispatch_cards/dc1/invoice-pack", send({ signed_paper_authorisation: true }));
  assert.equal(created.status, 201, created.message);
  const packPath = "/invoice-packs/" + created.data.id;
  const issued = await app.post("u_fin", packPath + "/issued-invoice", pastel({ file_content: PDF("invoice attached"), filename: "IN100234.pdf" }));
  assert.equal(issued.status, 201, issued.message);

  const options = (await app.get("u_sales", "/dispatch_cards/dc1/invoice-pack")).data.invoice_email;
  assert.deepEqual([options.mode, options.recipients.map(item => item.email)], ["dry_run", ["accounts@fictional-mine.org"]]);
  const dryRun = await app.post("u_sales", packPath + "/send-email", { recipient_email: "accounts@fictional-mine.org", idempotency_key: "invoice_email_fx_001" });
  assert.deepEqual([dryRun.status, dryRun.data.mode, dryRun.data.status], [200, "dry-run", "dry_run"]);
  assert.equal((await app.saved()).invoice_packs[0].status, "Invoice_Recorded", "a dry-run never marks the pack as delivered");
  assert.equal((await app.saved()).invoice_packs[0].delivery_record, undefined);
  assert.equal((await app.post("u_sales", packPath + "/send-email", { recipient_email: "stranger@fictional-mine.test", idempotency_key: "invoice_email_fx_002" })).code, "RECIPIENT_NOT_ALLOWED");

  const draft = await app.get("u_sales", packPath + "/email-draft");
  assert.equal(draft.status, 200);
  const mime = draft.bytes.toString("utf8");
  assert.ok(mime.includes("Content-Type: multipart/mixed"));
  assert.match(mime, /Subject: Invoice IN100234 \| QT-1/);
  assert.match(mime, /filename="Invoice\.pdf"/);
  assert.match(mime, /Content-Type: image\/jpeg; name="Signed-Timesheet-JOB-1\.jpg"/);
  assert.match(mime, /filename="Signed-Timesheet-JOB-1\.jpg"/);
  assert.match(mime, /filename="Work-and-materials\.pdf"/);
  assert.ok(mime.includes(signedBytes.toString("base64")), "the signed paper is attached byte-for-byte");
  assert.ok(!/^From:/mi.test(mime) && !/^To:/mi.test(mime), "Sales must choose and verify the email accounts");
  assert.equal((await app.get("u_client", packPath + "/email-draft")).status, 403);

  assert.equal((await app.post("u_sales", packPath + "/record-sent", { sent_reference: "Invoice IN100234 email" })).data.status, "With_Client");
  const reply = { decision: "return", signer_name: "T. Example", signer_role: "Client Supervisor", reply_reference: "RE: IN100234 - dates", invoice_number: "IN100234", sender_email: "accounts@fictional-mine.org", checked_sender: true, comment: "Please check the date range.", document_content: PDF("client email reply"), filename: "reply.pdf" };
  assert.equal((await app.post("u_sales", packPath + "/client-email-reply", { ...reply, sender_email: "unknown@fictional-mine.test" })).code, "CLIENT_SENDER_UNRECOGNIZED");
  const returned = await app.post("u_sales", packPath + "/client-email-reply", reply);
  assert.equal(returned.status, 200, returned.message);
  assert.equal(returned.data.status, "Payment_Query");
  assert.equal((await app.post("u_sales", packPath + "/client-email-reply", reply)).code, "REPLY_ALREADY_RECORDED");

  const approved = await app.post("u_sales", packPath + "/client-email-reply", { ...reply, decision: "accept", reply_reference: "RE: IN100234 - approved", comment: undefined, document_content: PDF("client approval") });
  assert.equal(approved.status, 200, approved.message);
  assert.equal(approved.data.status, "Payment_Approved");
  const saved = await app.saved();
  const storedReplies = saved.paper_files.filter(file => file.purpose === "client_invoice_reply");
  assert.equal(storedReplies.length, 2);
  assert.ok(saved.audit_logs.some(entry => entry.action === "CLIENT_EMAIL_INVOICE_QUERY_RECORDED"));
  assert.ok(saved.audit_logs.some(entry => entry.action === "CLIENT_EMAIL_PAYMENT_APPROVAL_RECORDED"));
  assert.equal(saved.invoice_packs[0].reply_history.length, 1);
  assert.equal(saved.invoice_packs[0].client_decision.source, "external_email");
});

test("signed authorisation requires the client stored signed sheets", async () => {
  const app = await start(db => { db.field_worksheets[0].paper_file_id = null; });
  const result = await app.post("u_sales", "/dispatch_cards/dc1/invoice-pack", send({ signed_paper_authorisation: true }));
  assert.equal(result.code, "SIGNED_PAPER_REQUIRED");
  assert.equal((await app.saved()).invoice_packs.length, 0);
});

test("one Pastel invoice can cover selected Job Cards from a quotation and the remaining Job Card can be invoiced later", async (t) => {
  const previousEnv = { ...process.env };
  t.after(() => { process.env = previousEnv; });
  const makePaper = (id, label) => {
    const bytes = Buffer.from(`%PDF-1.4 signed ${label} %%EOF`);
    return { id, client_id: "c1", filename: `${label}.pdf`, mime_type: "application/pdf", size_bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"), uploaded_by: "u_sales", content_base64: bytes.toString("base64") };
  };
  const app = await start(db => {
    db.clients[0].email = "accounts@fictional-mine.org";
    db.purchase_orders[0].po_amount = 2500;
    db.dispatch_cards.push(
      { id: "dc3", dispatch_number: "JOB-3", quotation_id: "q1", purchase_order_id: "po1", supervisor_id: "u_super", assigned_technician_ids: ["u_anna"], status: "active" },
      { id: "dc4", dispatch_number: "JOB-4", quotation_id: "q1", purchase_order_id: "po1", supervisor_id: "u_super", assigned_technician_ids: ["u_ben"], status: "active" }
    );
    db.field_worksheets.push(
      sheet("ws3", "dc3", "u_anna", 4, { paper_file_id: "pfile_job3", paper_entry: { client_paper_reference: "Book 1 sheet 2", signatory_name_on_paper: "T. Example" } }),
      sheet("ws4", "dc4", "u_ben", 5, { paper_file_id: "pfile_job4", paper_entry: { client_paper_reference: "Book 1 sheet 3", signatory_name_on_paper: "T. Example" } })
    );
    db.paper_files.push(makePaper("pfile_job3", "job-3-signed"), makePaper("pfile_job4", "job-4-signed"));
    const baseBytes = Buffer.from("%PDF-1.4 signed baseline %%EOF");
    Object.assign(db.paper_files[0], { mime_type: "application/pdf", sha256: createHash("sha256").update(baseBytes).digest("hex"), size_bytes: baseBytes.length, content_base64: baseBytes.toString("base64") });
  });
  const query = "/dispatch_cards/dc1/invoice-pack?job_ids=dc3,dc1";
  const preview = await app.get("u_sales", query);
  assert.equal(preview.status, 200, preview.message);
  assert.deepEqual(preview.data.selected_job_ids, ["dc1", "dc3"]);
  assert.deepEqual(preview.data.content.job_cards.map(item => item.number), ["JOB-1", "JOB-3"]);
  assert.equal(preview.data.content.hours.total, 18);
  assert.equal(preview.data.can.send, true);
  assert.equal((await app.get("u_sales", "/dispatch_cards/dc1/invoice-pack?job_ids=dc1,dc2")).code, "JOB_CARD_NOT_FOUND");

  const combined = await app.post("u_sales", "/dispatch_cards/dc1/invoice-pack", send({ selected_job_ids: ["dc3", "dc1"], signed_paper_authorisation: true }));
  assert.equal(combined.status, 201, combined.message);
  assert.deepEqual(combined.data.dispatch_card_ids.sort(), ["dc1", "dc3"]);
  const combinedPath = `/invoice-packs/${combined.data.id}`;
  const recorded = await app.post("u_fin", `${combinedPath}/issued-invoice`, pastel({ file_content: PDF("combined Pastel invoice"), filename: "IN100234.pdf" }));
  assert.equal(recorded.status, 201, recorded.message);
  const savedAfterFirst = await app.saved();
  assert.deepEqual(savedAfterFirst.invoices[0].dispatch_card_ids, ["dc1", "dc3"]);
  assert.deepEqual(savedAfterFirst.invoice_lines.map(line => [line.dispatch_card_id, line.quantity]).sort(), [["dc1", 14], ["dc3", 4]]);
  assert.equal(savedAfterFirst.quotes.find(item => item.id === "q1").status, "Field_Dispatch", "the unbilled Job Card keeps the quotation open");
  assert.equal((await app.get("u_sales", "/dispatch_cards/dc4/invoice-pack")).data.can.send, true);

  process.env.CONTROLLED_RECIPIENT_ALLOWLIST = "accounts@fictional-mine.org";
  process.env.COMMUNICATIONS_DRY_RUN = "true";
  process.env.ORAC_INVOICE_EMAIL_ENABLED = "true";
  const draft = await app.get("u_sales", `${combinedPath}/email-draft`);
  assert.equal(draft.status, 200, draft.message);
  const mime = draft.bytes.toString("utf8");
  assert.match(mime, /filename="Signed-Timesheet-JOB-1\.pdf"/);
  assert.match(mime, /filename="Signed-Timesheet-JOB-3\.pdf"/);
  assert.match(mime, /filename="Work-and-materials\.pdf"/);
  assert.equal((await app.post("u_sales", `${combinedPath}/record-sent`, { sent_reference: "Invoice IN100234 sent" })).data.status, "With_Client");
  const reply = { decision: "accept", signer_name: "T. Example", signer_role: "Client Supervisor", reply_reference: "RE: IN100234 approved",
    invoice_number: "IN100234", sender_email: "accounts@fictional-mine.org", checked_sender: true, document_content: PDF("approval reply"), filename: "approval.pdf" };
  assert.equal((await app.post("u_sales", `${combinedPath}/client-email-reply`, reply)).data.status, "Payment_Approved");

  const remaining = await app.post("u_sales", "/dispatch_cards/dc4/invoice-pack", send({ signed_paper_authorisation: true }));
  assert.equal(remaining.status, 201, remaining.message);
  const lastInvoice = await app.post("u_fin2", `/invoice-packs/${remaining.data.id}/issued-invoice`, pastel({ invoice_number: "IN100235", net_amount: 434.78, tax_amount: 65.22, total_amount: 500, file_content: PDF("remaining job invoice") }));
  assert.equal(lastInvoice.status, 201, lastInvoice.message);
  assert.equal((await app.saved()).quotes.find(item => item.id === "q1").status, "Invoiced");
});
