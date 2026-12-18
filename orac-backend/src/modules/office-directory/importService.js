// Approved setup import for offices: preview (no writes) -> commit (only what was previewed) -> rollback.
// Duplicate checks run against the file AND the directory (archived included). Placeholder rows are refused in production.
import { createHash } from "node:crypto";
import { KEYS, LIMITS, col, cleanText, done, fail, list, nameKey } from "./model.js";
import { createOffice, findOfficeDuplicate } from "./directoryService.js";

const CODE = /^[A-Z0-9][A-Z0-9_-]*$/;
function normaliseRow(raw, index) {
  const row = { index: index + 1, name: null, code: null, description: null, placeholder: false, issues: [] };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) { row.issues.push("Row is not an object."); return row; }
  const name = cleanText(raw.name, { label: "Name", max: LIMITS.name, required: true });
  if (!name.ok) row.issues.push(name.message); else row.name = name.value;
  const code = cleanText(raw.code, { label: "Code", max: LIMITS.code });
  if (!code.ok) row.issues.push(code.message);
  else if (code.value) { row.code = code.value.toUpperCase(); if (!CODE.test(row.code)) row.issues.push("Code may contain letters, digits, dashes and underscores."); }
  const desc = cleanText(raw.description, { label: "Description", max: LIMITS.description });
  if (!desc.ok) row.issues.push(desc.message); else row.description = desc.value;
  if (raw.placeholder !== undefined) {
    if (typeof raw.placeholder !== "boolean") row.issues.push("placeholder must be true or false."); else row.placeholder = raw.placeholder;
  }
  return row;
}
export const importToken = (rows) => createHash("sha256").update(JSON.stringify(rows.map((r) => [r.name, r.code, r.description, r.placeholder]))).digest("hex");

export function previewOfficeImport(db, rawRows, { production = false } = {}) {
  if (!Array.isArray(rawRows) || rawRows.length === 0) return fail(400, "NO_ROWS", "Provide at least one office row.");
  if (rawRows.length > LIMITS.importRows) return fail(400, "TOO_MANY_ROWS", `An import may hold at most ${LIMITS.importRows} rows.`);
  const rows = rawRows.map(normaliseRow);
  const seenNames = new Map(); const seenCodes = new Map();
  for (const row of rows) {
    if (production && row.placeholder) row.issues.push("Placeholder rows cannot be imported in production.");
    if (row.name) { const k = nameKey(row.name); if (seenNames.has(k)) row.duplicate_in_file = seenNames.get(k); else seenNames.set(k, row.index); }
    if (row.code) { if (seenCodes.has(row.code)) row.duplicate_in_file = row.duplicate_in_file ?? seenCodes.get(row.code); else seenCodes.set(row.code, row.index); }
    if (row.name || row.code) {
      const dup = findOfficeDuplicate(db, row.name, row.code);
      if (dup) { row.duplicate_existing = dup.office.id; row.duplicate_archived = dup.office.active === false; }
    }
    row.status = row.issues.length ? "invalid" : row.duplicate_in_file ? "duplicate_in_file" : row.duplicate_existing ? "duplicate_existing" : "create";
  }
  const count = (s) => rows.filter((r) => r.status === s).length;
  const summary = { total: rows.length, create: count("create"), duplicate_in_file: count("duplicate_in_file"), duplicate_existing: count("duplicate_existing"), invalid: count("invalid") };
  return done({ token: importToken(rows), summary, can_commit: summary.create === rows.length, rows });
}

export function commitOfficeImport(ctx, rawRows, token, { production = false, sourceLabel = null } = {}) {
  // An already-applied identical import is reported before duplicate checks, so a retry is safe.
  const preview = previewOfficeImport(ctx.db, rawRows, { production });
  if (!preview.ok) return preview;
  if (typeof token !== "string" || token !== preview.value.token) return fail(409, "PREVIEW_STALE", "The rows differ from what was previewed. Preview again before committing.");
  const earlier = list(ctx.db, KEYS.imports).find((b) => b.token === token && !b.rolled_back_at);
  if (earlier) return done({ batch: earlier, already_applied: true });
  if (!preview.value.can_commit) return fail(409, "IMPORT_BLOCKED", "Resolve the invalid and duplicate rows first; nothing was imported.");
  const batchId = ctx.newId("imp");
  const offices = col(ctx.db, KEYS.offices);
  const startLength = offices.length;
  const created = [];
  for (const row of preview.value.rows) {
    const made = createOffice(ctx, { name: row.name, code: row.code, description: row.description, placeholder: row.placeholder }, { import_batch_id: batchId });
    if (!made.ok) { offices.length = startLength; return made; } // all or nothing
    created.push(made.value.id);
  }
  const batch = { id: batchId, kind: "offices", token, source_label: sourceLabel, row_count: created.length, office_ids: created,
    created_at: ctx.nowIso, created_by: ctx.actor.id, rolled_back_at: null, rolled_back_by: null };
  col(ctx.db, KEYS.imports).push(batch);
  return done({ batch, already_applied: false }, { audit: [{ entity: "office_import", id: batchId, action: "OFFICE_IMPORT_COMMITTED", before: null, after: { id: batchId, row_count: created.length, office_ids: created } }] });
}

// Reversible while nothing depends on the imported offices.
export function rollbackOfficeImport(ctx, batchId) {
  const batch = list(ctx.db, KEYS.imports).find((b) => b.id === batchId);
  if (!batch) return fail(404, "IMPORT_NOT_FOUND", "Import not found.");
  if (batch.rolled_back_at) return done({ batch, removed: 0 });
  const ids = new Set(batch.office_ids);
  let used = 0;
  for (const id of ids) {
    if (list(ctx.db, KEYS.activities).some((a) => a.office_id === id) || list(ctx.db, KEYS.appointments).some((a) => a.office_id === id)
      || list(ctx.db, "internal_work_requests").some((r) => r.office_id === id)) used += 1;
  }
  if (used) return fail(409, "IMPORT_IN_USE", `Cannot roll back: ${used} imported office(s) already have activities, appointments or requests. Archive them instead.`);
  const offices = col(ctx.db, KEYS.offices);
  const before = offices.length;
  for (let i = offices.length - 1; i >= 0; i -= 1) if (ids.has(offices[i].id)) offices.splice(i, 1);
  batch.rolled_back_at = ctx.nowIso; batch.rolled_back_by = ctx.actor.id;
  const removed = before - offices.length;
  return done({ batch, removed }, { audit: [{ entity: "office_import", id: batch.id, action: "OFFICE_IMPORT_ROLLED_BACK", before: null, after: { id: batch.id, removed } }] });
}
export const importBatchView = (b) => ({ id: b.id, kind: b.kind, source_label: b.source_label ?? null, row_count: b.row_count, created_at: b.created_at, rolled_back_at: b.rolled_back_at ?? null });
export const listImportBatches = (db) => list(db, KEYS.imports).map(importBatchView).reverse();
