#!/usr/bin/env node
// Local preview / apply / rollback of the FICTIONAL 13-office import against a JSON file. Preview is the default.
//   node src/modules/office-directory/cli.js preview  --db ./scratch-db.json
//   node src/modules/office-directory/cli.js apply    --db ./scratch-db.json --execute
//   node src/modules/office-directory/cli.js rollback --db ./scratch-db.json --execute
// Refuses NODE_ENV=production and any database URL in the environment. Never contacts a live service.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { previewOfficeImport, commitOfficeImport, rollbackOfficeImport } from "./importService.js";
import { FICTIONAL_OFFICE_ROWS } from "./fixtures/fictionalOffices.js";
import { harareToday } from "./model.js";

const [command = "preview", ...rest] = process.argv.slice(2);
const flag = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };
const execute = rest.includes("--execute");

if (process.env.NODE_ENV === "production" || process.env.DATABASE_URL || process.env.PGHOST) {
  console.error("Stopped: this fixture tool only works on a local scratch JSON file, never a real database."); process.exit(1);
}
const file = flag("--db");
if (!file) { console.error("Stopped: pass --db <scratch json file>."); process.exit(1); }
const db = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { users: [] };
let n = 0;
const ctx = { db, actor: { id: "cli_fictional_admin" }, today: harareToday(), nowIso: new Date().toISOString(), newId: (p) => `${p}_cli_${Date.now()}_${++n}` };
const rows = FICTIONAL_OFFICE_ROWS.map((r) => ({ ...r }));
const save = () => { if (!execute) { console.log("Dry run: nothing written. Add --execute to write the scratch file."); return; } writeFileSync(file, JSON.stringify(db, null, 2)); console.log(`Written ${file}`); };

if (command === "preview") {
  const p = previewOfficeImport(db, rows);
  console.log(JSON.stringify(p.ok ? { token: p.value.token, summary: p.value.summary, can_commit: p.value.can_commit } : p, null, 2));
} else if (command === "apply") {
  const p = previewOfficeImport(db, rows);
  const r = commitOfficeImport(ctx, rows, p.value?.token);
  if (!r.ok) { console.error(`Stopped: ${r.message}`); process.exit(1); }
  console.log(`Batch ${r.value.batch.id}: ${r.value.batch.row_count} offices${r.value.already_applied ? " (already applied)" : ""}`);
  save();
} else if (command === "rollback") {
  const batch = [...(db.office_import_batches || [])].reverse().find((b) => !b.rolled_back_at);
  if (!batch) { console.log("No applied import to roll back."); process.exit(0); }
  const r = rollbackOfficeImport(ctx, batch.id);
  if (!r.ok) { console.error(`Stopped: ${r.message}`); process.exit(1); }
  console.log(`Rolled back ${batch.id}: removed ${r.value.removed}`);
  save();
} else { console.error("Usage: preview | apply | rollback"); process.exit(1); }
