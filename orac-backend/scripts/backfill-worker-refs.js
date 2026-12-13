// Docsys patch 0005: stable worker_ref backfill.
// Modes: --preview (read-only transaction), --apply (guarded write),
// --rollback --backup-id <id> (guarded restore of this migration's snapshot).
// Preview never creates a backup or mutates data. Every output contains counts only.
import pg from "pg";
import { isDeepStrictEqual } from "node:util";
import { secureConnectionString } from "../src/dbUrl.js";
import { backfillWorkerRefs } from "../src/workerRef.js";
import { requireDestructiveApply } from "./lib/destructiveGuard.js";

const args = process.argv.slice(2);
const preview = args.includes("--preview");
const apply = args.includes("--apply");
const rollback = args.includes("--rollback");
const backupIndex = args.indexOf("--backup-id");
const backupId = backupIndex >= 0 ? args[backupIndex + 1] : null;
if (args.length === 0) {
  console.log("No database connection was opened. Use --preview for a read-only database preview.");
  process.exit(0);
}
const modes = [preview, apply, rollback].filter(Boolean).length;
if (modes !== 1 || (rollback && (!backupId || !/^\d+$/.test(backupId))) || (!rollback && backupId)) {
  console.error("Usage: --preview | --apply | --rollback --backup-id <numeric-id>");
  process.exit(2);
}
if (args.length === 0) {
  console.log("No database connection was opened. Use --preview for a read-only database preview.");
  process.exit(0);
}

const phrase = rollback ? "restore-worker-ref-backfill" : "backfill-worker-refs";
if (preview) {
  const host = (() => { try { return new URL(process.env.DATABASE_URL || "").hostname.toLowerCase(); } catch { return ""; } })();
  const problems = [];
  if (!host) problems.push("DATABASE_URL host is missing or invalid.");
  if (process.env.NODE_ENV === "production") problems.push("Preview is refused in production.");
  if (String(process.env.ORAC_TARGET_DB_HOST || "").trim().toLowerCase() !== host) problems.push("Set ORAC_TARGET_DB_HOST to the exact non-production database host.");
  if (problems.length) { problems.forEach((problem) => console.error(`REFUSED: ${problem}`)); process.exit(1); }
} else {
  requireDestructiveApply({
    scriptName: rollback ? "rollback-worker-refs" : "backfill-worker-refs",
    phrase,
    effect: rollback ? `Restores worker-reference backup ${backupId}.` : "Assigns stable worker_refs to Technicians that lack one.",
    // --rollback is itself an explicit destructive operation; normalize only
    // the shared guard's switch while retaining all host and phrase checks.
    argv: rollback ? [...process.argv, "--apply"] : process.argv
  });
  if (!String(process.env.APPROVAL_REF || "").trim()) {
    console.error("REFUSED: APPROVAL_REF (owner approval reference) is required."); process.exit(1);
  }
}

const operator = String(process.env.ORAC_OPERATOR_NAME || "operator:cli").trim();
const pool = new pg.Pool({ connectionString: secureConnectionString(process.env.DATABASE_URL), ssl: { rejectUnauthorized: true }, max: 1, connectionTimeoutMillis: 10000 });
try {
  const client = await pool.connect();
  try {
    if (rollback) {
      await client.query("BEGIN");
      const current = await client.query("SELECT data FROM store WHERE id = 'main' FOR UPDATE");
      if (current.rowCount !== 1) throw new Error("The store is not initialized.");
      const backup = await client.query("SELECT data FROM store_backups WHERE id = $1 AND label = 'before-backfill-worker-refs'", [backupId]);
      if (!backup.rowCount) throw new Error("Backup ID is not a worker-reference backfill snapshot.");
      const db = current.rows[0].data;
      const snapshot = backup.rows[0].data;
      const appliedAt = (db.audit_logs || []).find((entry) => entry.action === "WORKER_REF_BACKFILL" && String(entry.new_values?.backup_id) === String(backupId))?.created_at;
      if (!appliedAt) throw new Error("No matching backfill audit record exists; selective rollback refused.");
      const originalTechs = (snapshot.users || []).filter((user) => user.role === "Technician" && !user.worker_ref);
      const targets = [];
      for (const original of originalTechs) {
        const currentUser = (db.users || []).find((user) => user.id === original.id);
        if (!currentUser || currentUser.role !== "Technician" || !currentUser.worker_ref) continue;
        const originalComparable = { ...original }; delete originalComparable.worker_ref;
        const currentComparable = { ...currentUser }; delete currentComparable.worker_ref;
        if (!isDeepStrictEqual(originalComparable, currentComparable)) throw new Error("A Technician profile changed since the backfill; selective rollback refused.");
        const changedAfterApply = (db.audit_logs || []).some((entry) => entry.entity_type === "user" && entry.entity_id === original.id && Date.parse(entry.created_at) > Date.parse(appliedAt));
        if (changedAfterApply) throw new Error("A Technician account was edited since the backfill; selective rollback refused.");
        targets.push(currentUser);
      }
      for (const user of targets) delete user.worker_ref;
      db.audit_logs = Array.isArray(db.audit_logs) ? db.audit_logs : [];
      db.audit_logs.push({ id: `audit_${Date.now().toString(36)}_wref_rollback`, actor_id: operator.startsWith("operator:") ? operator : `operator:${operator}`,
        entity_type: "user", entity_id: "bulk", action: "WORKER_REF_BACKFILL_ROLLBACK", old_values: null,
        new_values: { backup_id: String(backupId), removed: targets.length }, created_at: new Date().toISOString() });
      await client.query("UPDATE store SET data = $1 WHERE id = 'main'", [JSON.stringify(db)]);
      await client.query("COMMIT");
      console.log(JSON.stringify({ mode: "rollback", backup_id: String(backupId), removed: targets.length }));
    } else {
      if (preview) await client.query("BEGIN READ ONLY");
      else await client.query("BEGIN");
      const result = await client.query("SELECT data FROM store WHERE id = 'main'" + (preview ? "" : " FOR UPDATE"));
      if (result.rowCount !== 1) throw new Error("The store is not initialized.");
      const db = result.rows[0].data;
      const report = backfillWorkerRefs(db);
      if (preview) {
        await client.query("ROLLBACK");
        console.log(JSON.stringify({ mode: "preview", technicians: report.technicians, already_had: report.already_had, would_assign: report.assigned }));
      } else {
        const approvalRef = String(process.env.APPROVAL_REF).trim();
        await client.query("CREATE TABLE IF NOT EXISTS store_backups (id BIGSERIAL PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), label TEXT NOT NULL, data JSONB NOT NULL)");
        const backup = await client.query("INSERT INTO store_backups (label, data) VALUES ('before-backfill-worker-refs', (SELECT data FROM store WHERE id = 'main')) RETURNING id");
        const newBackupId = backup.rows[0].id;
        db.audit_logs = Array.isArray(db.audit_logs) ? db.audit_logs : [];
        db.audit_logs.push({ id: `audit_${Date.now().toString(36)}_wref`, actor_id: operator.startsWith("operator:") ? operator : `operator:${operator}`,
          entity_type: "user", entity_id: "bulk", action: "WORKER_REF_BACKFILL", old_values: null,
          new_values: { assigned: report.assigned, approval_ref: approvalRef, backup_id: newBackupId }, created_at: new Date().toISOString() });
        await client.query("UPDATE store SET data = $1 WHERE id = 'main'", [JSON.stringify(db)]);
        await client.query("COMMIT");
        console.log(JSON.stringify({ mode: "apply", backup_id: String(newBackupId), technicians: report.technicians, already_had: report.already_had, assigned: report.assigned }));
      }
    }
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
} finally { await pool.end(); }
