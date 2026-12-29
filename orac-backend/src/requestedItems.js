import { z } from "zod";

// The items a client asks for. The website enquiry, the client portal request and the Sales lead all use this one
// shape, and each item becomes one line of the draft quotation. A client never sends a price.
export const REQUESTED_ITEM_LIMITS = Object.freeze({ count: 40, description: 200, unit: 20, quantity: 1_000_000 });

export const RequestedItemsSchema = z.array(z.strictObject({
  description: z.string().trim().min(1, "Describe each item").max(REQUESTED_ITEM_LIMITS.description, "An item description can be up to 200 characters"),
  quantity: z.number().positive("Quantity must be more than zero").max(REQUESTED_ITEM_LIMITS.quantity, "Quantity is too large").nullable().optional(),
  unit: z.string().trim().max(REQUESTED_ITEM_LIMITS.unit, "A unit can be up to 20 characters").optional()
})).max(REQUESTED_ITEM_LIMITS.count, "Send at most 40 items");

// Fixed key order, so the same items always give the same stored record and the same retry fingerprint.
export function canonicalRequestedItems(items) {
  return (Array.isArray(items) ? items : []).map((item) => ({
    description: String(item.description).trim(),
    quantity: item.quantity ?? null,
    unit: String(item.unit || "").trim()
  }));
}
