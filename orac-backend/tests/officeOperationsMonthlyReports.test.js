import assert from "node:assert/strict";
import { test } from "node:test";
import { roles } from "../src/permissions.js";
import { authoriseOfficeReport, buildOfficeMonthlyReport, harareDateKey } from "../src/services/officeMonthlyReports.js";
import { createMonthlyReportHandler } from "../src/modules/office-operations/monthlyReportHandler.js";
import { createOfficeOperationsHandlers } from "../src/modules/office-operations/dueItems.js";

const NOW = new Date("2026-12-18T08:00:00Z");
const directory = () => ({
  offices: [{ id: "o1", name: "Fictional North", active: true }, { id: "o2", name: "Fictional South", active: true }],
  appointments: [
    { id: "a1", office_id: "o1", user_id: "n1", starts_on: "2026-01-01", ends_on: null },
    { id: "a2", office_id: "o2", user_id: "s1", starts_on: "2026-01-01", ends_on: null },
    { id: "a3", office_id: "o1", user_id: "gone", starts_on: "2025-01-01", ends_on: "2026-06-30" }
  ],
  employment: []
});
const baseUsers = () => ["n1", "s1", "gone", "fin1"].map(id => ({ id, is_active: true, role: id === "fin1" ? roles.FINANCE : roles.OPERATIONS }));

function setup() {
  const db = { users: baseUsers(), notifications: [] };
  const audits = [];
  const due = createOfficeOperationsHandlers({ readDirectory: directory, clock: () => NOW });
  const res = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json(p) { return { code: this.statusCode, ...p }; } });
  const act = (handler, id, { body, params, query } = {}) =>
    handler({ user: { id }, db, body, params: params || {}, query: query || {}, store: { audit: (...a) => audits.push(a[4]) } }, res());
  const report = createMonthlyReportHandler({ readDirectory: directory, clock: () => NOW, env: {} });
  return { db, audits, due, act, report };
}
const bill = over => ({ officeId: "o1", title: "Fictional hosting", supplier: "Fictional Supplier", kind: "subscription", amount: 40, currency: "USD", dueDate: "2026-12-10", ...over });
const section = (data, key) => data.sections.find(item => item.key === key);

test("month boundaries use Africa/Harare dates", () => {
  assert.equal(harareDateKey("2026-11-30T21:59:59Z"), "2026-11-30");
  assert.equal(harareDateKey("2026-11-30T22:00:00Z"), "2026-12-01");
  assert.equal(harareDateKey("2026-12-31T22:00:00Z"), "2027-01-01");
  assert.equal(harareDateKey("2026-12-05"), "2026-12-05");
  assert.equal(harareDateKey("not a date"), null);
});

test("another office's data, an out-of-month record, and amended/reversed records", () => {
  const { db, audits, due, act, report } = setup();
  const make = over => act(due.createDueItem, "fin1", { body: bill(over) }).data;
  const kept = make({ dueDate: "2026-12-10", amount: 40 });                       // in month, untouched
  const amended = make({ title: "Amended bill", dueDate: "2026-12-12", amount: 100 });
  const cancelled = make({ title: "Cancelled bill", dueDate: "2026-12-14", amount: 25 });
  const reopened = make({ title: "Paid then reversed", dueDate: "2026-12-15", amount: 10 });
  make({ title: "Other office", officeId: "o2", dueDate: "2026-12-10", amount: 999 });   // another office
  make({ title: "Last month", dueDate: "2026-11-30", amount: 77 });                      // out of month
  make({ title: "Next month", dueDate: "2027-01-01", amount: 88 });                      // out of month

  assert.equal(act(due.amendDueItem, "fin1", { params: { id: amended.id }, body: { amount: 120, reason: "Supplier corrected the invoice" } }).code, 200);
  assert.equal(act(due.setDueItemState, "fin1", { params: { id: cancelled.id }, body: { state: "cancelled", reason: "Contract ended" } }).code, 200);
  act(due.setDueItemState, "fin1", { params: { id: reopened.id }, body: { state: "paid", reason: "Paid" } });
  act(due.setDueItemState, "fin1", { params: { id: reopened.id }, body: { state: "open", reason: "Payment bounced" } });

  // transport rows: Harare date decides the month (23:30Z on 30 Nov is already 1 Dec in Harare; 22:30Z on 31 Dec is 1 Jan).
  db.transport_requests = [
    { id: "t-in-1", officeId: "o1", createdAt: "2026-11-30T23:30:00Z", status: "Approved" },
    { id: "t-in-2", officeId: "o1", createdAt: "2026-12-31T21:30:00Z", status: "Awaiting department approval" },
    { id: "t-out-prev", officeId: "o1", createdAt: "2026-11-30T21:30:00Z", status: "Approved" },
    { id: "t-out-next", officeId: "o1", createdAt: "2026-12-31T22:30:00Z", status: "Approved" },
    { id: "t-other-office", officeId: "o2", createdAt: "2026-12-10T08:00:00Z", status: "Approved" }
  ];
  db.invoice_payments = [{ id: "customer-receipt", office_id: "o1", amount_minor: 5000, currency: "USD", due_date: "2026-12-11", state: "open" }];

  const result = act(report, "n1", { query: { office_id: "o1", month: "2026-12" } });
  assert.equal(result.code, 200);
  const { data } = result;

  const bills = section(data, "bills_owed");
  assert.equal(bills.record_count, 4, "other office and out-of-month bills are not counted");
  assert.deepEqual(bills.by_state, { open: 3, cancelled: 1 });
  assert.deepEqual(bills.amounts_by_state.open, { USD: 4000 + 12000 + 1000 }, "amended record uses its current value");
  assert.equal(bills.amounts_by_state.cancelled.USD, 2500);
  assert.equal(bills.amended_count, 1);
  assert.equal(bills.reversed_count, 2, "cancelled and payment-reversed are both flagged");
  assert.equal(bills.lines.find(line => line.id === amended.id).original_amount_minor, 10000);
  assert.ok(!JSON.stringify(data).includes("customer-receipt"), "customer receipts stay out");
  assert.ok(!JSON.stringify(data).includes("999"), "no trace of the other office's amount");
  assert.deepEqual(data.excluded, { out_of_month: 4, unusable_date: 0 }, "2 bills and 2 transport requests fall outside the month");
  const transport = section(data, "transport");
  assert.deepEqual(transport.lines.map(line => line.id), ["t-in-1", "t-in-2"], "Harare boundaries, own office only");
  assert.equal(audits.at(-1), "OFFICE_MONTHLY_REPORT_GENERATED");
});

test("report is deterministic: same records give the same hash; an amendment changes it", () => {
  const { db, due, act } = setup();
  const created = act(due.createDueItem, "fin1", { body: bill() }).data;
  const office = { id: "o1", name: "Fictional North" };
  const first = buildOfficeMonthlyReport({ db, office, month: "2026-12", now: NOW });
  const again = buildOfficeMonthlyReport({ db, office, month: "2026-12", now: new Date(NOW.getTime() + 1000) });
  assert.equal(first.source_hash, again.source_hash);
  act(due.amendDueItem, "fin1", { params: { id: created.id }, body: { amount: 41, reason: "Correction" } });
  assert.notEqual(buildOfficeMonthlyReport({ db, office, month: "2026-12", now: NOW }).source_hash, first.source_hash);
});

test("authorisation: other office, ended appointment, unknown office, no directory and bad input are refused", () => {
  const { db, audits, act, report } = setup();
  const ask = (user, office_id, month = "2026-12") => act(report, user, { query: { office_id, month } });
  assert.equal(ask("n1", "o1").code, 200);
  assert.equal(ask("s1", "o1").code, 403, "another office's member");
  assert.equal(ask("n1", "o2").code, 403);
  assert.equal(ask("gone", "o1").code, 403, "ended appointment is preserved but no longer authorises");
  assert.equal(ask("fin1", "o1").code, 403, "login role alone grants nothing");
  assert.equal(ask("n1", "missing").code, 403);
  assert.equal(ask("n1", "o1", "2026-13").code, 400);
  assert.equal(ask("n1", "").code, 400);
  db.users.find(user => user.id === "n1").is_active = false;
  assert.equal(ask("n1", "o1").code, 403);
  assert.equal(audits.filter(a => a === "OFFICE_MONTHLY_REPORT_GENERATED").length, 1, "refusals are not audited as generated reports");

  const noDirectory = createMonthlyReportHandler({ readDirectory: null, clock: () => NOW, env: {} });
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(p) { return { code: this.statusCode, ...p }; } };
  assert.equal(noDirectory({ user: { id: "n1" }, db: { users: baseUsers() }, query: { office_id: "o1", month: "2026-12" }, store: { audit() {} } }, res).code, 503);

  const configured = createMonthlyReportHandler({ readDirectory: directory, clock: () => NOW, env: { ORAC_OFFICE_REPORT_ROLES: JSON.stringify([roles.FINANCE]) } });
  assert.equal(act(configured, "fin1", { query: { office_id: "o2", month: "2026-12" } }).code, 200, "only an explicitly configured role may read any office");
  assert.equal(authoriseOfficeReport({ actor: { id: "x", is_active: true, role: roles.MANAGEMENT }, officeId: "o1", directory: directory(), now: NOW }).ok, false);
});
