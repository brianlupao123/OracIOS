import { pool, connectWithRetry } from "./pool.js";
import { screenReadCollections } from "./screenReadProjection.js";
import { createStore as createJsonStore, normalizeDb } from "./store.js";
import { AppError } from "./shared/errors/AppError.js";

// The pilot uses one JSONB aggregate. It is deliberately initialized only by
// scripts/seed-neon.js, never by a failed request or server startup.
// How long a save waits for the save in front of it. Without a limit, one stuck
// save left every later save showing "Saving..." indefinitely (staging, 14 December
// 2026). The caller gets a retryable 503 instead; nothing has been changed yet.
export const WRITE_LOCK_WAIT_MS = 30_000;

// New paper files move from the record into their own table in the same transaction as the save, so a file
// and the Timesheets that point to it are kept together or not at all.
async function moveNewFiles(client, db) {
  for (const file of db.paper_files || []) {
    if (!file.content_base64) continue;
    await client.query("INSERT INTO stored_files (id, sha256, mime_type, content) VALUES ($1, $2, $3, $4)",
      [file.id, file.sha256, file.mime_type, Buffer.from(file.content_base64, "base64")]);
    delete file.content_base64;
  }
}

export function createStore(_filePath, databasePool = pool, { lockWaitMs = WRITE_LOCK_WAIT_MS } = {}) {
  const helpers = createJsonStore(":memory:");
  let lock = Promise.resolve();

  async function acquire() {
    let unlock;
    const previous = lock;
    lock = new Promise((resolve) => { unlock = resolve; });
    let timer;
    const waited = await Promise.race([
      previous.then(() => "ready"),
      // Not unref'd: the wait must be able to end even when nothing else keeps the process busy.
      new Promise((resolve) => { timer = setTimeout(() => resolve("timeout"), lockWaitMs); })
    ]);
    clearTimeout(timer);
    if (waited === "timeout") {
      // Keep the queue intact: this slot opens as soon as the save ahead finishes.
      previous.then(() => unlock());
      // AppError keeps this message in production (plain 5xx errors become "Internal server error.").
      throw new AppError(
        "Another change is still being saved. Nothing was changed; please try again in a moment.",
        503,
        { code: "STORE_BUSY" }
      );
    }
    let released = false;
    return () => {
      if (!released) {
        released = true;
        unlock();
      }
    };
  }

  return {
    driver: "postgres",
    id: helpers.id,
    audit: helpers.audit,
    recalculateVariance: helpers.recalculateVariance,
    async read(options = { lock: true }) {
      if (!options.lock) {
        const client = await connectWithRetry(databasePool);
        try {
          // Limit transfer to the data used by explicitly supported read-only routes.
          // Never use a projection for writes, which must retain the complete aggregate.
          const collections = screenReadCollections(options.projection);
          const sql = collections
            ? "SELECT COALESCE((SELECT jsonb_object_agg(key, store.data -> key) FROM unnest($1::text[]) AS keys(key) WHERE store.data ? key), '{}'::jsonb) AS data FROM store WHERE id = 'main'"
            : options.projection === "auth"
              ? "SELECT jsonb_build_object('users', COALESCE(data->'users', '[]'::jsonb)) AS data FROM store WHERE id = 'main'"
              : "SELECT data FROM store WHERE id = 'main'";
          const result = collections ? await client.query(sql, [collections]) : await client.query(sql);
          if (result.rowCount !== 1) {
            throw Object.assign(new Error("Database is not initialized. Run npm run seed:neon first."), { status: 503 });
          }
          return { db: normalizeDb(result.rows[0].data, { seedDemoRecords: false }), release: null };
        } finally {
          client.release();
        }
      }

      const releaseLock = await acquire();
      let client;
      try {
        client = await connectWithRetry(databasePool);
        await client.query("BEGIN");
        await client.query("SET LOCAL lock_timeout = '5s'");
        await client.query("SET LOCAL statement_timeout = '10s'");
        const result = await client.query("SELECT data FROM store WHERE id = 'main' FOR UPDATE");
        if (result.rowCount !== 1) {
          throw Object.assign(new Error("Database is not initialized. Run npm run seed:neon first."), { status: 503 });
        }
        const db = normalizeDb(result.rows[0].data, { seedDemoRecords: false });
        return { db, release: { client, releaseLock } };
      } catch (error) {
        try {
          if (client) {
            await client.query("ROLLBACK").catch(() => {});
            client.release();
          }
        } finally {
          releaseLock();
        }
        throw error;
      }
    },
    async write(db, context) {
      if (!context?.client || context.released) return;
      const { client } = context;
      try {
        await moveNewFiles(client, db);
        const result = await client.query("UPDATE store SET data = $1 WHERE id = 'main'", [db]);
        if (result.rowCount !== 1) throw new Error("Database state was not saved.");
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        context.released = true;
        client.release();
        context.releaseLock();
      }
    },
    /** The bytes of a signed paper file, or null. Its details are in the record's paper_files list. */
    async readStoredFile(id) {
      const client = await connectWithRetry(databasePool);
      try {
        const result = await client.query("SELECT content FROM stored_files WHERE id = $1", [id]);
        return result.rows[0]?.content || null;
      } finally {
        client.release();
      }
    },
    async release(context) {
      if (context?.client && !context.released) {
        context.released = true;
        try {
          await context.client.query("ROLLBACK");
        } finally {
          context.client.release();
          context.releaseLock();
        }
      }
    }
  };
}
