import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import express from "express";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import apiRouter from "../src/router.js";
import { persistenceMiddleware } from "../src/persistenceMiddleware.js";
import { createScopedJsonParser, DEFAULT_JSON_BODY_LIMIT, POD_UPLOAD_JSON_BODY_LIMIT, isPodUploadRequest } from "../src/middleware/jsonBodyLimit.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { createStore, normalizeDb } from "../src/store.js";
import { generateToken } from "../src/middleware/auth.js";
import { MAX_POD_ATTACHMENT_BYTES } from "../src/customerDeliveries.js";
import { roles } from "../src/permissions.js";

function makeFictionalPdf(byteLength, label = "ORAC Fictional POD Scan") {
  const header = Buffer.from(`%PDF-1.4\n%${label}\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n`, "utf8");
  if (byteLength <= header.length) return header.subarray(0, byteLength);
  const pad = Buffer.alloc(byteLength - header.length, 0x20);
  return Buffer.concat([header, pad]);
}

function buildApp(store) {
  const app = express();
  app.use(createScopedJsonParser());
  app.use("/api", persistenceMiddleware(store));
  app.use("/api", apiRouter);
  app.use("/api", (_req, res) => res.status(404).json({ success: false, message: "API route not found." }));
  app.use(errorHandler);
  return app;
}

function listenApp(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function stopServer(server) {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

test("server.js wires selectScopedJsonParser and keeps non-POD routes at 1 MiB", () => {
  const serverSource = readFileSync(new URL("../server.js", import.meta.url), "utf8");
  assert.match(serverSource, /selectScopedJsonParser/);
  assert.match(serverSource, /express\.json\(\{\s*limit:\s*DEFAULT_JSON_BODY_LIMIT\s*\}\)/);
  assert.match(serverSource, /express\.json\(\{\s*limit:\s*POD_UPLOAD_JSON_BODY_LIMIT\s*\}\)/);
  assert.doesNotMatch(serverSource, /app\.use\(express\.json\(\{\s*limit:\s*"1mb"\s*\}\)\)/);
  assert.equal(DEFAULT_JSON_BODY_LIMIT, "1mb");
  assert.equal(POD_UPLOAD_JSON_BODY_LIMIT, "8mb");
  assert.equal(MAX_POD_ATTACHMENT_BYTES, 5 * 1024 * 1024);

  assert.equal(isPodUploadRequest({ method: "POST", path: "/api/customer-deliveries/cdel_1/verify" }), true);
  assert.equal(isPodUploadRequest({ method: "POST", path: "/api/customer-deliveries/cdel_1/attachments" }), true);
  assert.equal(isPodUploadRequest({ method: "POST", path: "/api/customer-deliveries" }), false);
  assert.equal(isPodUploadRequest({ method: "POST", path: "/api/quotes" }), false);
  assert.equal(isPodUploadRequest({ method: "GET", path: "/api/customer-deliveries/cdel_1/attachments/att_1" }), false);
});

test("POD routes accept near-5 MiB base64 uploads, reject oversized (>5 MiB / >8 MiB) & non-POD >1 MiB, and survive restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "orac-pod-limit-"));
  const dbFile = join(dir, "db.json");
  let server = null;

  try {
    const db = normalizeDb({}, { seedDemoRecords: false });
    db.company_profile = { company_name: "Orac Fictional Pilot", currency: "USD" };
    db.users.push(
      { id: "u_ops_1", name: "Ops Creator", role: roles.OPERATIONS, is_active: true },
      { id: "u_ops_2", name: "Ops Verifier", role: roles.OPERATIONS, is_active: true },
      { id: "u_fin_1", name: "Finance Maker", role: roles.FINANCE, is_active: true },
      { id: "u_fin_2", name: "Finance Checker", role: roles.FINANCE, is_active: true },
      { id: "u_c1", name: "Kwekwe Buyer", role: roles.CLIENT_VIEWER, client_id: "c1", is_active: true },
      { id: "u_c2", name: "Midlands Buyer", role: roles.CLIENT_VIEWER, client_id: "c2", is_active: true }
    );
    db.clients.push({ id: "c1", name: "Kwekwe Copper Fictional" }, { id: "c2", name: "Midlands Chrome Fictional" });
    db.quotes.push(
      { id: "q1", quote_number: "Q-POD-LIM-1", client_id: "c1", status: "Field_Dispatch", currency: "USD", total_amount: 500 },
      { id: "q_svc_ws", quote_number: "Q-SVC-WS-1", client_id: "c1", status: "Field_Dispatch", currency: "USD", total_amount: 100 }
    );
    db.quote_lines.push(
      { id: "ql1", quotation_id: "q1", po_line_number: "1", description: "Wear Liner Kit", pricing_basis: "material", unit_of_measure: "each", quantity: 5, unit_price: 100, line_total: 500, unit_price_cents: 10000, line_total_cents: 50000 },
      { id: "ql_svc_ws", quotation_id: "q_svc_ws", po_line_number: "1", description: "Service Inspection", pricing_basis: "labor", unit_of_measure: "hour", quantity: 4, unit_price: 25, line_total: 100 }
    );
    db.purchase_orders.push(
      { id: "po1", quotation_id: "q1", po_reference: "PO-LIM-1", po_amount: 500, status: "verified" },
      { id: "po_svc_ws", quotation_id: "q_svc_ws", po_reference: "PO-SVC-WS-1", po_amount: 100, status: "verified" }
    );
    db.dispatch_cards.push(
      { id: "dc1", dispatch_number: "JOB-LIM-1", quotation_id: "q1", purchase_order_id: "po1" },
      { id: "dc_svc_ws", dispatch_number: "JOB-SVC-WS-1", quotation_id: "q_svc_ws", purchase_order_id: "po_svc_ws" }
    );
    db.field_worksheets.push({ id: "fw1", dispatch_card_id: "dc_svc_ws", technician_id: "u_ops_1", status: "Supervisor_Approved", hours: 4, work_date: "2026-12-06" });
    writeFileSync(dbFile, JSON.stringify(db, null, 2));

    const tokenFor = (id) => generateToken(db.users.find((u) => u.id === id));

    let store = createStore(dbFile);
    server = await listenApp(buildApp(store));
    let baseUrl = `http://127.0.0.1:${server.address().port}/api`;

    // 1. Non-POD route still enforces 1 MiB protection (HTTP 413)
    const oversizedQuoteRes = await fetch(`${baseUrl}/quotes`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor("u_ops_1")}` },
      body: JSON.stringify({ filler: "x".repeat(1.2 * 1024 * 1024) })
    });
    assert.equal(oversizedQuoteRes.status, 413);
    const oversizedQuoteJson = await oversizedQuoteRes.json();
    assert.equal(oversizedQuoteJson.code, "PAYLOAD_TOO_LARGE");

    // 2. Create two supply deliveries for upload path 1 (inline verify) & path 2 (post-verify attach)
    const del1Res = await fetch(`${baseUrl}/customer-deliveries`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor("u_ops_1")}` },
      body: JSON.stringify({ quotation_id: "q1", purchase_order_id: "po1", dispatch_card_id: "dc1", delivery_number: "DN-LIM-1", lines: [{ quote_line_id: "ql1", delivered_quantity: 2 }] })
    });
    assert.equal(del1Res.status, 201);
    const del1Id = (await del1Res.json()).data.id;

    const del2Res = await fetch(`${baseUrl}/customer-deliveries`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor("u_ops_1")}` },
      body: JSON.stringify({ quotation_id: "q1", purchase_order_id: "po1", dispatch_card_id: "dc1", delivery_number: "DN-LIM-2", lines: [{ quote_line_id: "ql1", delivered_quantity: 2 }] })
    });
    assert.equal(del2Res.status, 201);
    const del2Id = (await del2Res.json()).data.id;
    const ver2Empty = await fetch(`${baseUrl}/customer-deliveries/${del2Id}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor("u_ops_2")}` },
      body: JSON.stringify({ proof_of_delivery_ref: "POD-LIM-772", receiver_name: "Buyer 1" })
    });
    assert.equal(ver2Empty.status, 200);

    // 3. Oversized >5 MiB (5.1 MiB) scan gets clean 400 POD_ATTACHMENT_TOO_LARGE; >8 MiB JSON gets 413 PAYLOAD_TOO_LARGE
    const over5MibPdf = makeFictionalPdf(5 * 1024 * 1024 + 102400, "Oversized 5.1 MiB POD");
    const over5Res = await fetch(`${baseUrl}/customer-deliveries/${del2Id}/attachments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor("u_ops_2")}` },
      body: JSON.stringify({
        original_name: "oversized-scan.pdf",
        mime_type: "application/pdf",
        content_base64: `data:application/pdf;base64,${over5MibPdf.toString("base64")}`
      })
    });
    assert.equal(over5Res.status, 400);
    const over5Body = await over5Res.json();
    assert.equal(over5Body.code, "POD_ATTACHMENT_TOO_LARGE");
    assert.match(over5Body.message, /5 MiB/);

    const over8MibRes = await fetch(`${baseUrl}/customer-deliveries/${del2Id}/attachments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor("u_ops_2")}` },
      body: JSON.stringify({ original_name: "huge.pdf", mime_type: "application/pdf", content_base64: "A".repeat(8.3 * 1024 * 1024) })
    });
    assert.equal(over8MibRes.status, 413);

    // 4. Both upload paths succeed with ~4.8 MiB scanned PDFs (~6.4 MiB base64 JSON, well over old 1 MiB cap!)
    const pdf1Bytes = makeFictionalPdf(4.8 * 1024 * 1024, "Verify Near Limit 4.8 MiB");
    const pdf1Sha = createHash("sha256").update(pdf1Bytes).digest("hex");
    const verifyBigRes = await fetch(`${baseUrl}/customer-deliveries/${del1Id}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor("u_ops_2")}` },
      body: JSON.stringify({
        proof_of_delivery_ref: "POD-LIM-771",
        receiver_name: "Buyer 1",
        proof_attachment: {
          original_name: "pod-verify-48mib.pdf",
          mime_type: "application/pdf",
          content_base64: `data:application/pdf;base64,${pdf1Bytes.toString("base64")}`
        }
      })
    });
    assert.equal(verifyBigRes.status, 200);
    const att1 = (await verifyBigRes.json()).data.proof_attachment;
    assert.equal(att1.size_bytes, pdf1Bytes.length);
    assert.equal(att1.sha256, pdf1Sha);

    const pdf2Bytes = makeFictionalPdf(4.8 * 1024 * 1024 + 128, "Attach Near Limit 4.8 MiB");
    const pdf2Sha = createHash("sha256").update(pdf2Bytes).digest("hex");
    const attachBigRes = await fetch(`${baseUrl}/customer-deliveries/${del2Id}/attachments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor("u_c1")}` },
      body: JSON.stringify({
        original_name: "pod-attach-48mib.pdf",
        mime_type: "application/pdf",
        content_base64: `data:application/pdf;base64,${pdf2Bytes.toString("base64")}`
      })
    });
    assert.equal(attachBigRes.status, 201);
    const att2 = (await attachBigRes.json()).data.proof_attachment;
    assert.equal(att2.size_bytes, pdf2Bytes.length);
    assert.equal(att2.sha256, pdf2Sha);

    // Issue partial supply invoice before restart
    const draftRes = await fetch(`${baseUrl}/dispatch_cards/dc1/legacy-invoice-drafts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor("u_fin_1")}` },
      body: JSON.stringify({ idempotency_key: "lim-draft-1" })
    });
    const draftBody = await draftRes.json();
    assert.equal(draftRes.status, 201, JSON.stringify(draftBody));
    const draftId = draftBody.data.id;
    const issueRes = await fetch(`${baseUrl}/legacy-invoice-drafts/${draftId}/issue`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor("u_fin_2")}` },
      body: JSON.stringify({ idempotency_key: "lim-issue-1" })
    });
    const issueBody = await issueRes.json();
    assert.equal(issueRes.status, 201, JSON.stringify(issueBody));
    const invId = issueBody.data.id;

    // 5. Simulate full backend restart with fresh store instance against dbFile
    await stopServer(server);
    store = createStore(dbFile);
    server = await listenApp(buildApp(store));
    baseUrl = `http://127.0.0.1:${server.address().port}/api`;

    // Authorized Finance & Client Viewer 1 download exact binary bytes after restart
    for (const [uid, delId, attId, expectedSha, expectedLen] of [
      ["u_fin_2", del1Id, att1.id, pdf1Sha, pdf1Bytes.length],
      ["u_c1", del2Id, att2.id, pdf2Sha, pdf2Bytes.length]
    ]) {
      const dlRes = await fetch(`${baseUrl}/customer-deliveries/${delId}/attachments/${attId}`, {
        headers: { Authorization: `Bearer ${tokenFor(uid)}` }
      });
      assert.equal(dlRes.status, 200);
      const buf = Buffer.from(await dlRes.arrayBuffer());
      assert.equal(buf.length, expectedLen);
      assert.equal(createHash("sha256").update(buf).digest("hex"), expectedSha);
    }

    // Cross-client Viewer 2 refused; Finance individual worksheet PDF still 403
    const crossAttRes = await fetch(`${baseUrl}/customer-deliveries/${del1Id}/attachments/${att1.id}`, {
      headers: { Authorization: `Bearer ${tokenFor("u_c2")}` }
    });
    assert.equal(crossAttRes.status, 403);
    const finWsRes = await fetch(`${baseUrl}/documents/worksheets/fw1.pdf`, {
      headers: { Authorization: `Bearer ${tokenFor("u_fin_2")}` }
    });
    assert.equal(finWsRes.status, 403);

    // Delivery Note PDF & Issued Invoice PDF cite the uploaded attachments after restart
    const dnPdf = Buffer.from(await (await fetch(`${baseUrl}/documents/delivery-notes/${del1Id}.pdf`, { headers: { Authorization: `Bearer ${tokenFor("u_fin_2")}` } })).arrayBuffer()).toString("latin1");
    assert.match(dnPdf, /pod-verify-48mib\.pdf/);
    const invPdf = Buffer.from(await (await fetch(`${baseUrl}/documents/invoices/${invId}.pdf`, { headers: { Authorization: `Bearer ${tokenFor("u_fin_2")}` } })).arrayBuffer()).toString("latin1");
    assert.match(invPdf, /pod-verify-48mib\.pdf/);
    assert.match(invPdf, /pod-attach-48mib\.pdf/);
  } finally {
    if (server) await stopServer(server);
    rmSync(dir, { recursive: true, force: true });
  }
});
