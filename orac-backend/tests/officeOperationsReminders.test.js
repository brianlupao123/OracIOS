import assert from "node:assert/strict";
import { test } from "node:test";
import { roles } from "../src/permissions.js";
import { getVisibleNotifications } from "../src/controllers/notificationController.js";
import { resolveLeadDays, updateOfficeDueReminders } from "../src/services/officeDueReminders.js";
import { createOfficeOperationsHandlers } from "../src/modules/office-operations/dueItems.js";

const users = () => [
  { id: "hr1", role: roles.HR, is_active: true, name: "Fictional HR" },
  { id: "hr2", role: roles.HR, is_active: false },
  { id: "fin1", role: roles.FINANCE, is_active: true },
  { id: "sales1", role: roles.SALES, is_active: true },
  { id: "fleet1", role: roles.FLEET, is_active: true },
  { id: "emp1", role: roles.OPERATIONS, is_active: true, name: "Fictional Employee" }
];
const directoryWith = employment => () => ({ offices: [{ id: "o1", name: "Fictional", active: true }], appointments: [], employment });
const seen = (db, id) => getVisibleNotifications(db, db.users.find(user => user.id === id)).map(n => n.type);
const at = iso => new Date(iso);

test("HR employment expiry: role-targeted, Harare boundary, lead time, duplicates, resolved after correction", () => {
  const db = { users: users(), notifications: [] };
  const employment = [{ user_id: "emp1", starts_on: "2026-01-01", ends_on: "2027-01-01", status: "active" }];
  const readDirectory = () => ({ offices: [], appointments: [], employment });
  // 2026-12-17T22:00Z is already 2026-12-18 00:00 in Harare: 2027-01-01 is exactly 14 days away.
  const now = at("2026-12-17T22:00:00Z");
  updateOfficeDueReminders(db, now, { readDirectory });
  updateOfficeDueReminders(db, now, { readDirectory });
  updateOfficeDueReminders(db, at("2026-12-18T05:00:00Z"), { readDirectory });
  assert.equal(db.notifications.length, 1, "one notice per active HR user, no duplicates");
  assert.deepEqual(seen(db, "hr1"), ["hr_employment_expiry"]);
  for (const id of ["hr2", "fin1", "sales1", "fleet1", "emp1"]) assert.deepEqual(seen(db, id), [], id);

  // One minute earlier (still 17 Dec 23:59 in Harare) the expiry is 15 days away: no notice.
  const early = { users: users(), notifications: [] };
  updateOfficeDueReminders(early, at("2026-12-17T21:59:00Z"), { readDirectory });
  assert.equal(early.notifications.length, 0);

  // Lead time is configurable.
  const wide = { users: users(), notifications: [] };
  updateOfficeDueReminders(wide, at("2026-12-01T10:00:00Z"), { readDirectory, leadDays: { hr: 40 } });
  assert.equal(wide.notifications.length, 1);

  // Correction: the end date moves out of the window, then the record is ended.
  employment[0].ends_on = "2027-03-01";
  updateOfficeDueReminders(db, at("2026-12-18T06:00:00Z"), { readDirectory });
  assert.deepEqual(seen(db, "hr1"), []);
  assert.ok(db.notifications[0].resolved_at);
});

test("missing or failing directory skips HR safely and never resolves existing notices", () => {
  const db = { users: users(), notifications: [] };
  const employment = [{ user_id: "emp1", ends_on: "2026-12-25", status: "active" }];
  updateOfficeDueReminders(db, at("2026-12-18T08:00:00Z"), { readDirectory: () => ({ employment }) });
  assert.equal(db.notifications.length, 1);
  for (const readDirectory of [undefined, () => { throw new Error("down"); }, () => ({ offices: [] })]) {
    const result = updateOfficeDueReminders(db, at("2026-12-18T09:00:00Z"), { readDirectory });
    assert.match(result.skipped[0], /directory unavailable/);
  }
  assert.equal(db.notifications[0].resolved_at, undefined);
  assert.deepEqual(seen(db, "hr1"), ["hr_employment_expiry"]);
});

test("lead time setting falls back instead of disabling reminders", () => {
  assert.equal(resolveLeadDays("30"), 30);
  assert.equal(resolveLeadDays(0), 0);
  for (const bad of [undefined, "", "abc", -1, 1.5, 91, null]) assert.equal(resolveLeadDays(bad), 14);
});

function harness(readDirectory = directoryWith([])) {
  const db = { users: users(), notifications: [] };
  const audits = [];
  const handlers = createOfficeOperationsHandlers({ readDirectory, clock: () => at("2026-12-18T08:00:00Z") });
  const call = (handler, id, body, params = {}) => {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { return { code: this.statusCode, ...payload }; } };
    return handler({ user: { id }, db, body, params, store: { audit: (...args) => audits.push(args[4]) } }, res);
  };
  return { db, audits, handlers, call };
}
const bill = (over = {}) => ({
  officeId: "o1", title: "Fictional hosting", supplier: "Fictional Supplier", kind: "subscription",
  amount: 40, currency: "usd", dueDate: "2026-12-30", ...over
});

test("Finance due items: scope, audit, notice, correction resolves it, receipts stay separate", () => {
  const { db, audits, handlers, call } = harness();
  db.invoice_payments = [{ id: "rcpt-1", amount: 50, due_date: "2026-12-20", state: "open", kind: "expense" }]; // customer receipt: must never alert
  assert.equal(call(handlers.createDueItem, "sales1", bill()).code, 403);
  assert.equal(call(handlers.createDueItem, "fin1", bill({ officeId: "nope" })).code, 400);
  assert.equal(call(handlers.createDueItem, "fin1", bill({ amount: 0.001 })).code, 400);
  assert.equal(call(handlers.createDueItem, "fin1", bill({ kind: "receipt" })).code, 400);
  assert.equal(call(handlers.createDueItem, "fin1", bill({ dueDate: "2026-02-30" })).code, 400);

  const created = call(handlers.createDueItem, "fin1", bill());
  assert.equal(created.code, 201);
  assert.equal(created.data.amount_minor, 4000);
  const id = created.data.id;
  assert.deepEqual(audits, ["FINANCE_DUE_ITEM_CREATED"]);
  assert.deepEqual(seen(db, "fin1"), ["finance_due_item"]);
  for (const user of ["hr1", "sales1", "fleet1", "emp1"]) assert.deepEqual(seen(db, user), [], user);
  assert.equal(db.notifications.length, 1, "customer receipt produced no notice");

  assert.equal(call(handlers.amendDueItem, "fin1", { dueDate: "2027-06-30" }, { id }).code, 400, "reason required");
  assert.equal(call(handlers.amendDueItem, "fin1", { dueDate: "2027-06-30", reason: "Supplier moved the date" }, { id }).code, 200);
  assert.deepEqual(seen(db, "fin1"), [], "notice resolved after correction");
  assert.equal(call(handlers.listDueItems, "fin1").data[0].history.length, 2);
  assert.equal(call(handlers.listDueItems, "sales1").code, 403);
  assert.equal(call(handlers.listDueItems, "fin1").data.length, 1);
});

test("Finance due items: overdue is a separate critical notice; paid and reversal are audited", () => {
  const { db, audits, handlers, call } = harness();
  const id = call(handlers.createDueItem, "fin1", bill({ dueDate: "2026-12-30" })).data.id;
  db.notifications.forEach(n => assert.equal(n.phase, "upcoming"));
  // Time passes: the due date is now behind us.
  updateOfficeDueReminders(db, at("2027-01-02T08:00:00Z"), { readDirectory: directoryWith([]) });
  const visible = getVisibleNotifications(db, db.users.find(user => user.id === "fin1"));
  assert.equal(visible.length, 1);
  assert.equal(visible[0].severity, "critical");

  assert.equal(call(handlers.setDueItemState, "fin1", { state: "paid" }, { id }).code, 400, "reason required");
  assert.equal(call(handlers.setDueItemState, "fin1", { state: "paid", reason: "Paid by transfer" }, { id }).code, 200);
  assert.deepEqual(seen(db, "fin1"), [], "paid resolves the overdue notice");
  assert.equal(call(handlers.setDueItemState, "fin1", { state: "paid", reason: "again" }, { id }).code, 409);
  assert.equal(call(handlers.amendDueItem, "fin1", { amount: 10, reason: "x" }, { id }).code, 409, "paid items cannot be amended");
  const reopened = call(handlers.setDueItemState, "fin1", { state: "open", reason: "Payment bounced" }, { id });
  assert.equal(reopened.data.history.at(-1).change.reversal, true);
  assert.ok(audits.includes("FINANCE_DUE_ITEM_STATE_CHANGED"));
});
