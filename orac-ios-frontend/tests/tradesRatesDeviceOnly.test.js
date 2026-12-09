import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const adminPage = read("../src/pages/AdminPage.jsx");
const quickActions = read("../src/components/QuickActionsBar.jsx");
const rateBooks = read("../src/components/RateBooksPanel.jsx");
const accessPolicy = read("../src/accessPolicy.js");

test("Admin account management links to the server-backed versioned wage workflow", () => {
  assert.match(adminPage, /navigate\("\/finance#rate-books"\)/);
  assert.match(adminPage, /Saved Rate Books/);
  assert.doesNotMatch(adminPage, /TradesAndRatesModal|tradesModalOpen|tradeMaster/);
  const adminActions = quickActions.split('case "Admin":')[1].split('case "Management":')[0];
  const managementActions = quickActions.split('case "Management":')[1].split('case "Sales":')[0];
  const financeActions = quickActions.split('case "Finance":')[1].split('default:')[0];
  assert.match(adminActions, /title: "Saved Rate Books"/);
  assert.match(adminActions, /id: "bulk_import"/);
  assert.match(adminActions, /id: "commercial_ledger"/);
  assert.match(adminActions, /navigate\("\/finance#rate-books"\)/);
  assert.doesNotMatch(managementActions, /trades_and_rates|Saved Rate Books/);
  assert.match(managementActions, /id: "executive_reports"/);
  assert.match(managementActions, /id: "quotations"/);
  assert.match(financeActions, /title: "Saved Rate Books"/);
  assert.match(financeActions, /navigate\("\/finance#rate-books"\)/);
  assert.doesNotMatch(quickActions, /TradesAndRatesModal|tradesModalOpen|setTradesModalOpen/);
  assert.match(accessPolicy, /"\/finance": \[ROLES\.ADMIN, ROLES\.FINANCE\]/);
});

test("the linked rate-book section persists drafts and applies its review/publish lifecycle", () => {
  assert.match(rateBooks, /id="rate-books"/);
  assert.match(rateBooks, /rateBooks\.createDraft/);
  assert.match(rateBooks, /rateBooks\.review/);
  assert.match(rateBooks, /rateBooks\.publish/);
  assert.match(rateBooks, /const canManage = \["Admin", "Finance"\]\.includes/);
});
