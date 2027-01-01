import { z } from "zod";

// For lists of real things that can never be complete (vehicle types, qualifications, mine sites): any short text is
// accepted and stored in the style of the list, so "Tipper truck" and "TIPPER TRUCK" are one type. Never use this for
// statuses, roles or approvals.
export const listCode = (value) => String(value ?? "").trim().toUpperCase().replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_+|_+$/g, "");

export const listedOrOther = (label) => z.string().max(60, `${label} can be up to 60 characters`)
  .transform(listCode)
  .refine((code) => code.length > 0, `${label} is required`);
