import express from "express";

export const DEFAULT_JSON_BODY_LIMIT = "1mb";
export const POD_UPLOAD_JSON_BODY_LIMIT = "8mb";

const POD_UPLOAD_ROUTE_RE = /^\/api\/(?:customer-deliveries\/[^/]+\/(?:verify|attachments)|paper-files|invoice-packs\/[^/]+\/(?:issued-invoice|client-email-reply)|purchase_orders\/[^/]+\/client-amendments)\/?$/;

/**
 * Returns true only for POST routes that accept a base64 file: POD proof attachments, signed paper Timesheets, a client's amended PO
 * and the issued Pastel invoice.
 * Scopes the larger 8 MiB JSON body ceiling strictly to those endpoints so
 * the rest of the API keeps the 1 MiB protection against oversized payloads.
 */
export function isPodUploadRequest(req) {
  if (req?.method !== "POST") return false;
  const path = String(req.path || String(req.url || "").split("?")[0]);
  return POD_UPLOAD_ROUTE_RE.test(path);
}

export function selectScopedJsonParser({ defaultParser, podParser }) {
  return (req, res, next) => {
    if (isPodUploadRequest(req)) {
      return podParser(req, res, next);
    }
    return defaultParser(req, res, next);
  };
}

/**
 * Express JSON body parser middleware that applies `podLimit` (8 MiB, fitting a
 * 5 MiB binary file after base64 + JSON envelope overhead) solely to POD upload
 * endpoints while keeping `defaultLimit` (1 MiB) for every other route.
 */
export function createScopedJsonParser({
  defaultLimit = DEFAULT_JSON_BODY_LIMIT,
  podLimit = POD_UPLOAD_JSON_BODY_LIMIT
} = {}) {
  return selectScopedJsonParser({
    defaultParser: express.json({ limit: defaultLimit }),
    podParser: express.json({ limit: podLimit })
  });
}
