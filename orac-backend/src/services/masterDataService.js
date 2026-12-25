// Shared create operations for master data that is created in bulk by the importer
// and one at a time by the admin forms. Each function does exactly what the
// request handler did before it was moved here: permission check, defaults,
// append to the collection, audit entry. Behaviour of the admin routes is unchanged.
import { requirePermission, roles } from "../permissions.js";

// A rule that the old handler answered with HTTP 400. The handler catches this and
// answers with the same status and body as before.
export class MasterDataRuleError extends Error {
  constructor(message) {
    super(message);
    this.name = "MasterDataRuleError";
    this.status = 400;
  }
}

// The ownership audit entry written when the Register Client form chooses a main salesperson.
// assignCommercialOwnership asks the user for a reason; here the reason is the registration itself.
export const CLIENT_REGISTERED_OWNERSHIP_REASON = "Main salesperson chosen when the client was registered.";

// salesOwnerId is passed only by the Register Client form (adminController.createClient). It is
// never read from `input`, so the client import, which calls this with parsed sheet rows, cannot
// set Sales access. The checks match assignCommercialOwnership: Admin or Management only, and the
// main salesperson must be an active Sales user.
export function createClientRecord({ db, store, actor, input, salesOwnerId = "" }) {
  requirePermission(actor, "manageClients");
  if (salesOwnerId) {
    requirePermission(actor, "manageCommercialOwnership");
    const owner = (db.users || []).find((u) => u.id === salesOwnerId);
    if (!owner || owner.role !== roles.SALES || owner.is_active === false) {
      throw new MasterDataRuleError("The main salesperson must be an active Sales user.");
    }
  }
  const client = {
    id: store.id("c"),
    name: input.name,
    client_type: input.client_type,
    contact_person: input.contact_person || "",
    email: input.email || "",
    is_active: true
  };
  if (salesOwnerId) {
    client.primary_sales_owner_id = salesOwnerId;
    client.account_team_user_ids = [];
  }
  db.clients.push(client);
  store.audit(db, actor, "client", client.id, "ADMIN_CLIENT_CREATED", null, client);
  if (salesOwnerId) {
    store.audit(db, actor, "client", client.id, "COMMERCIAL_OWNERSHIP_ASSIGNED",
      { primary_sales_owner_id: null, account_team_user_ids: [] },
      { primary_sales_owner_id: salesOwnerId, account_team_user_ids: [], reason: CLIENT_REGISTERED_OWNERSHIP_REASON });
  }
  return client;
}

export function createCatalogItemRecord({ db, store, actor, input }) {
  requirePermission(actor, "manageCatalog");
  // Negative-price guard: enforced by the schema and again here (kept from the old handler).
  if (Number(input.unit_price) < 0) {
    throw new MasterDataRuleError("Unit price cannot be negative.");
  }
  const item = {
    id: store.id("cat"),
    item_code: input.item_code,
    item_name: input.item_name,
    category: input.category || "",
    unit_of_measure: input.unit_of_measure || "",
    unit_price: Number(input.unit_price),
    material_grade: input.material_grade || "",
    dimensions: input.dimensions || ""
  };
  db.catalog_items.push(item);
  store.audit(db, actor, "catalog_item", item.id, "ADMIN_CATALOG_ITEM_CREATED", null, item);
  return item;
}
