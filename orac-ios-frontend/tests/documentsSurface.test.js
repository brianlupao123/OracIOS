import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
test("document workspace exposes all protected quote-to-invoice PDF endpoints", () => {
  const client = read("src/api/client.js");
  for (const path of [
    "/documents/quotes/",
    "/documents/purchase-orders/",
    "/documents/job-cards/",
    "/documents/worksheets/",
    "/documents/invoices/",
    "/documents/invoice-readiness-pack/",
    "/documents/invoice-previews/",
    "/documents/order-acknowledgments/",
    "/documents/delivery-notes/",
    "/documents/client-statements/",
    "/documents/payment-receipts/",
    "/documents/credit-notes/",
    "/documents/finance-schedule.pdf",
    "/documents/procurement-requisitions/",
    "/documents/supplier-pos/",
    "/documents/goods-received-notes/",
    "/documents/store-issue-vouchers/",
    "/documents/vehicle-dispatches/",
    "/documents/maintenance-requests/",
    "/documents/fleet-compliance-report.pdf",
    "/documents/ppe-checklists/",
    "/documents/toolbox-talks/",
    "/documents/jsa-records/",
    "/documents/quality-inspections/",
    "/documents/hse-incidents/",
    "/documents/artisan-compliance/",
    "/documents/leave-requests/"
  ]) {
    assert.match(client, new RegExp(path.replace(/[/.]/g, "\\$&")));
  }
  const docsPage = read("src/pages/DocumentsPage.jsx");
  assert.match(docsPage, /data-evidence="documents-ready"/);
  assert.match(docsPage, /data-evidence="specialist-documents-scope"/);
  assert.match(docsPage, /canViewDeliveryNote\s*=\s*\[[^\]]*"Client Viewer"/);
  assert.match(docsPage, /client_statements/);
  assert.match(read("src/components/FinanceOpenOrdersPanel.jsx"), /data-evidence="open-order-document-actions"/);
  assert.match(read("src/components/FinanceOpenOrdersPanel.jsx"), /client_statements/);
  const settlePanel = read("src/components/InvoiceSettlementPanel.jsx");
  assert.match(settlePanel, /payment_receipts/);
  assert.match(settlePanel, /credit_notes/);
  assert.match(read("src/pages/ProcurementPage.jsx"), /procurement_requisitions/);
  assert.match(read("src/pages/ProcurementPage.jsx"), /supplier_pos/);
  assert.match(read("src/pages/ProcurementPage.jsx"), /goods_received_notes/);
  assert.match(read("src/pages/ProcurementPage.jsx"), /store_issue_vouchers/);
  assert.match(read("src/pages/FleetManagementPage.jsx"), /fleetCompliancePdf/);
  assert.match(read("src/pages/HseCompliancePage.jsx"), /ppe_checklists/);
  assert.match(read("src/pages/HseCompliancePage.jsx"), /toolbox_talks/);
  assert.match(read("src/pages/HseCompliancePage.jsx"), /hse_incidents/);
  assert.match(read("src/pages/ArtisanVaultPage.jsx"), /artisan_compliance/);
});

test("client quotation PDF link uses the canonical protected quote-document route", () => {
  const clientPortal = read("src/pages/ClientPortalPage.jsx");
  assert.match(clientPortal, /\/api\/documents\/quotes\/\$\{q\.id\}\.pdf/);
  assert.doesNotMatch(clientPortal, /\/api\/documents\/quote\/\$\{q\.id\}\/pdf/);
});
