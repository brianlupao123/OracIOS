import { roles } from "./permissions.js";

const invoiceAmountRoles = [roles.ADMIN, roles.MANAGEMENT, roles.FINANCE];
const quoteAmountRoles = [...invoiceAmountRoles, roles.SALES];

// Keep workflow metadata explicit so new price fields and nested totals stay private.
const commercialCollections = new Map([
  ["quotes", {
    amountRoles: quoteAmountRoles,
    metadata: [
      "id", "quote_number", "client_id", "client_name", "mine_site_id", "mine_site_name",
      "equipment_tag_id", "source_lead_id", "status", "title", "scope_of_work", "scope_summary",
      "po_number", "client_po", "client_po_reference", "client_po_date", "validity_days",
      "commercial_acceptance_status", "root_quote_id", "revision_of_quote_id", "revision_number",
      "sales_owner_id", "created_by", "created_at", "updated_at", "v5_commercial_workflow"
    ]
  }],
  ["quote_lines", {
    amountRoles: quoteAmountRoles,
    metadata: [
      "id", "quotation_id", "work_package_id", "catalog_item_id", "item_code",
      "item_name", "item_description", "description", "quantity", "unit", "unit_of_measure",
      "line_type", "sequence"
    ]
  }],
  ["invoices", {
    amountRoles: invoiceAmountRoles,
    metadata: [
      "id", "invoice_number", "client_id", "client_name", "quotation_id", "dispatch_card_id",
      "purchase_order_id", "status", "generated_by", "issued_by", "generated_at", "issued_at",
      "invoice_date", "due_date", "created_at", "updated_at"
    ]
  }]
]);

export function restrictCommercialCollectionAmounts(collectionName, rows, role) {
  const policy = commercialCollections.get(collectionName);
  if (!policy || policy.amountRoles.includes(role)) return rows;

  return rows.map((row) => {
    const restricted = { amounts_withheld: true };
    for (const field of policy.metadata) {
      if (!Object.hasOwn(row, field)) continue;
      const value = row[field];
      if (value === null || ["string", "number", "boolean"].includes(typeof value)) {
        restricted[field] = value;
      }
    }
    return restricted;
  });
}
