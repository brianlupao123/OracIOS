import test from "node:test";
import assert from "node:assert/strict";

import {
  getStockItems,
  getSuppliers,
  getLowStockReport,
  createStockItem
} from "../src/controllers/inventoryController.js";
import {
  getAlerts,
  getSummary,
  postScanAlerts
} from "../src/controllers/reorderAlertController.js";
import { roles } from "../src/permissions.js";

function makeMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    }
  };
}

function makeDb() {
  return {
    users: [
      { id: "u_admin", role: roles.ADMIN, name: "Alice Admin", is_active: true },
      { id: "u_proc", role: roles.PROCUREMENT, name: "Penny Procurement", is_active: true },
      { id: "u_ops", role: roles.OPERATIONS, name: "Oliver Ops", is_active: true }
    ],
    suppliers: [
      { id: "sup_1", name: "Supplier One", is_active: true, lead_time_days: 5 }
    ],
    stock_items: [
      { id: "si_1", item_code: "ITEM-01", item_name: "Lining Rubber", quantity_on_hand: 5, reorder_level: 20, unit_of_measure: "m", supplier_id: "sup_1" }
    ],
    reorder_alerts: [
      { id: "ra_1", stock_item_id: "si_1", status: "open", urgency: "critical", quantity_on_hand: 5, reorder_level: 20 }
    ],
    audit_log: []
  };
}

test("Procurement & Stores can read stock items, suppliers, low stock and reorder alerts", () => {
  const db = makeDb();
  const actor = db.users.find((u) => u.id === "u_proc");

  // getStockItems
  const resStock = makeMockRes();
  getStockItems({ db, user: { id: actor.id, role: actor.role } }, resStock);
  assert.equal(resStock.statusCode, 200);
  assert.equal(resStock.body.success, true);
  assert.equal(resStock.body.data.length, 1);
  assert.equal(resStock.body.data[0].item_code, "ITEM-01");

  // getSuppliers
  const resSup = makeMockRes();
  getSuppliers({ db, user: { id: actor.id, role: actor.role } }, resSup);
  assert.equal(resSup.statusCode, 200);
  assert.equal(resSup.body.success, true);
  assert.equal(resSup.body.data.length, 1);

  // getLowStockReport
  const resLow = makeMockRes();
  getLowStockReport({ db, user: { id: actor.id, role: actor.role } }, resLow);
  assert.equal(resLow.statusCode, 200);
  assert.equal(resLow.body.success, true);
  assert.equal(resLow.body.data.length, 1);

  // getAlerts (from req.db in postgres mode, app.locals empty)
  const resAlerts = makeMockRes();
  getAlerts({ db, app: { locals: {} }, query: {}, user: { id: actor.id, role: actor.role } }, resAlerts);
  assert.equal(resAlerts.statusCode, 200);
  assert.equal(resAlerts.body.ok, true);
  assert.equal(resAlerts.body.alerts.length, 1);

  // getSummary
  const resSummary = makeMockRes();
  getSummary({ db, app: { locals: {} }, user: { id: actor.id, role: actor.role } }, resSummary);
  assert.equal(resSummary.statusCode, 200);
  assert.equal(resSummary.body.ok, true);
  assert.equal(resSummary.body.summary.total, 1);
  assert.equal(resSummary.body.summary.critical, 1);
});

test("Procurement & Stores cannot perform inventory write mutations (manageInventory remains protected)", () => {
  const db = makeDb();
  const actor = db.users.find((u) => u.id === "u_proc");

  const res = makeMockRes();
  assert.throws(
    () => createStockItem({ db, user: { id: actor.id, role: actor.role }, body: { item_code: "X" } }, res),
    (err) => {
      assert.equal(err.status, 403);
      return true;
    }
  );
});
