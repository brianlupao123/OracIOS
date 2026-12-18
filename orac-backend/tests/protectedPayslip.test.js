import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import express from "express";
import documentsRouter from "../src/modules/documents/routes.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { createStore } from "../src/store.js";
import { persistenceMiddleware } from "../src/persistenceMiddleware.js";

const first = { id: "worker-a", role: "Technician", is_active: true };
const second = { id: "worker-b", role: "Human Resources", employee_code: "FICTIONAL-002", is_active: true };
const finance = { id: "finance", role: "Finance", is_active: true };
const rows = [
  { worker_id: first.id, employee_code: "FICTIONAL-001", gross_minor: 52500, deductions_minor: 5000, net_minor: 47500 },
  { worker_id: second.id, employee_code: "FICTIONAL-002", gross_minor: 86000, deductions_minor: 10000, net_minor: 76000 }
];
const batch = {
  id: "fixture-approved", currency: "USD", source_reference: "FICTIONAL-SOURCE",
  source_revision: 2, period_start: "2026-11-01", period_end: "2026-11-30",
  status: "approved", approved_at: "2026-12-03T00:00:00Z", rows
};
const db = {
  users: [first, second, finance, { id: "inactive", role: "Technician", is_active: false }],
  payslip_import_batches: [
    { ...batch, id: "fixture-old", source_revision: 1 },
    batch,
    { ...batch, id: "fixture-pending", source_revision: 3, status: "pending_review" },
    { ...batch, id: "fixture-other", source_reference: "OTHER-SOURCE", rows: [rows[1]] }
  ]
};

const verifyPdf = `
from io import BytesIO
import base64, json, sys
from pypdf import PdfReader, PdfWriter

payload = json.load(sys.stdin)
raw = base64.b64decode(payload["bytes"])
reader = PdfReader(BytesIO(raw), strict=True)
assert reader.is_encrypted
encryption = reader.trailer["/Encrypt"]
assert encryption["/R"] == 6 and encryption["/Length"] == 256
assert not reader.decrypt("")
assert not reader.decrypt("wrong-fictional-password")
assert reader.decrypt(payload["password"])
assert len(reader.pages) == 1
page = reader.pages[0]
text = " ".join(page.extract_text().split())
assert "FICTIONAL-001" in text and "FICTIONAL-002" not in text
assert "475.00" in text and "Net pay" in text and "Payroll revision" in text
assert "/Logo" in page["/Resources"]["/XObject"]
writer = PdfWriter()
writer.add_page(page)
# Newer pypdf seeks while writing, which a pipe cannot do, so the page is written to memory first (as the server does).
out = BytesIO()
writer.write(out)
sys.stdout.buffer.write(out.getvalue())
`;

let server;
let origin;
let directory;
let dbFile;
const firstKey = "ab".repeat(32);
const secondKey = "cd".repeat(32);
const pdfRuntime = process.env.ORAC_PAYSLIP_PYTHON;

function keyring(active, keys) {
  process.env.ORAC_PAYSLIP_ISSUANCE_ACTIVE_KEY = active;
  process.env.ORAC_PAYSLIP_ISSUANCE_KEYS = JSON.stringify(keys);
}

before(async () => {
  keyring("first", { first: firstKey });
  directory = await mkdtemp(join(tmpdir(), "orac-payslip-issued-"));
  dbFile = join(directory, "fictional-payroll.json");
  await writeFile(dbFile, JSON.stringify(db));
  const app = express();
  app.use(express.json());
  app.use("/api", persistenceMiddleware(createStore(dbFile)), (req, _res, next) => {
    req.user = { id: req.get("x-fixture-user") };
    next();
  }, documentsRouter);
  app.use(errorHandler);
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + server.address().port + "/api";
});

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
  if (dbFile) await unlink(dbFile);
  if (directory) await rmdir(directory);
});

async function request(path, id = first.id, method = "GET") {
  const response = await fetch(origin + path, { method, headers: { "x-fixture-user": id } });
  assert.equal(response.headers.get("cache-control"), "no-store");
  return response;
}

const list = "/payroll/my-payslips";
const record = list + "/fixture-approved";
const pdf = "/documents/payslips/fixture-approved.pdf";
const disk = async () => JSON.parse(await readFile(dbFile, "utf8"));

test("the worker list omits secrets and only exposes effective approved unissued revisions", async () => {
  const response = await request(list);
  const { data } = await response.json();
  assert.equal(data.available, true);
  assert.deepEqual(data.records.map(({ id, issued }) => [id, issued]), [["fixture-approved", false]]);
  assert.equal(data.records[0].net_minor, undefined);
  assert.equal(data.records[0].password, undefined);
  assert.equal((await request(pdf)).status, 409);
  assert.equal((await request(record + "/password")).status, 409);
});

test("other workers, Finance or inactive workers cannot get or issue a private document", async () => {
  const own = await request(list, second.id);
  assert.equal(own.status, 200);
  assert.ok((await own.json()).data.records.some((row) => row.id === "fixture-other"));
  for (const [id, actor, status] of [
    ["fixture-other", first.id, 404], ["fixture-old", first.id, 404], ["fixture-pending", first.id, 404],
    ["fixture-approved", "inactive", 403], ["fixture-approved", finance.id, 403]
  ]) {
    assert.equal((await request("/documents/payslips/" + id + ".pdf", actor)).status, status);
    assert.equal((await request(list + "/" + id + "/password", actor)).status, status);
    assert.equal((await request(list + "/" + id + "/issue", actor, "POST")).status, status);
  }
});

test("missing key configuration or unavailable encryption returns no PDF and saves nothing", async () => {
  keyring("missing", {});
  assert.equal((await request(pdf)).status, 503);
  assert.equal((await request(record + "/issue", first.id, "POST")).status, 503);
  assert.deepEqual((await (await request(list)).json()).data, { available: false, records: [] });
  keyring("first", { first: firstKey });
  process.env.ORAC_PAYSLIP_PYTHON = "missing-orac-pdf-runtime";
  try {
    const response = await request(record + "/issue", first.id, "POST");
    assert.equal(response.status, 503);
    assert.match(response.headers.get("content-type"), /application\/json/);
    assert.deepEqual((await disk()).payslip_issued_documents || [], []);
  } finally {
    if (pdfRuntime === undefined) delete process.env.ORAC_PAYSLIP_PYTHON;
    else process.env.ORAC_PAYSLIP_PYTHON = pdfRuntime;
  }
});

test("one encrypted artifact is saved across concurrent retries and is recoverable after key rotation and correction", {
  skip: process.env.ORAC_TEST_PROTECTED_PAYSLIP_PDF !== "1"
}, async () => {
  const responses = await Promise.all([
    request(record + "/issue", first.id, "POST"), request(record + "/issue", first.id, "POST")
  ]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 201]);
  const firstResponse = await request(pdf);
  assert.equal(firstResponse.status, 200);
  assert.equal(firstResponse.headers.get("x-content-type-options"), "nosniff");
  assert.match(firstResponse.headers.get("content-disposition"), /^attachment; filename="PAY-[0-9A-F]+\.pdf"$/);
  const bytes = Buffer.from(await firstResponse.arrayBuffer());
  const { data: { password } } = await (await request(record + "/password")).json();
  const saved = await disk();
  assert.equal(saved.payslip_issued_documents.length, 1);
  assert.equal(saved.audit_logs.filter((event) => event.action === "PAYSLIP_ISSUED").length, 1);
  assert.equal(saved.payslip_issued_documents[0].key_id, "first");
  assert.equal(JSON.stringify(saved).includes(password), false);
  assert.equal(bytes.includes(password), false);

  const checked = spawnSync(pdfRuntime || (process.platform === "win32" ? "python" : "python3"), ["-I", "-c", verifyPdf], {
    input: JSON.stringify({ bytes: bytes.toString("base64"), password }), timeout: 8000
  });
  assert.equal(checked.status, 0, checked.stderr.toString());

  keyring("second", { first: firstKey, second: secondKey });
  const reopened = Buffer.from(await (await request(pdf)).arrayBuffer());
  assert.deepEqual(reopened, bytes);
  assert.equal((await (await request(record + "/password")).json()).data.password, password);

  saved.payslip_import_batches.push({ ...batch, id: "fixture-correction", source_revision: 4 });
  await writeFile(dbFile, JSON.stringify(saved));
  const { data } = await (await request(list)).json();
  assert.ok(data.records.some((item) => item.id === batch.id && item.superseded && item.issued));
  assert.deepEqual(Buffer.from(await (await request(pdf)).arrayBuffer()), bytes);

  assert.equal((await request(list + "/fixture-correction/issue", first.id, "POST")).status, 201);
  const corrected = (await disk()).payslip_issued_documents.find((item) => item.batch_id === "fixture-correction");
  assert.equal(corrected.key_id, "second");
  assert.notEqual((await (await request(list + "/fixture-correction/password")).json()).data.password, password);

  keyring("second", { second: secondKey });
  assert.equal((await request(pdf)).status, 503);
  assert.equal((await request(record + "/password")).status, 503);
  keyring("second", { first: firstKey, second: secondKey });
  const corrupted = await disk();
  corrupted.payslip_issued_documents[0].pdf_base64 = "AAAA";
  await writeFile(dbFile, JSON.stringify(corrupted));
  assert.equal((await request(pdf)).status, 503);
});
