// Database identity without secrets: only hashes of host:port and host:port/database are ever shown.
import { createHash } from "node:crypto";

const sha = (text) => `sha256:${createHash("sha256").update(text).digest("hex").slice(0, 16)}`;

export function fingerprintDatabaseUrl(databaseUrl) {
  let url;
  try {
    url = new URL(String(databaseUrl));
  } catch {
    throw new Error("The value is not a valid database URL (it is not echoed here).");
  }
  if (!/^postgres(?:ql)?:$/.test(url.protocol) || !url.hostname) {
    throw new Error("The value is not a PostgreSQL URL (it is not echoed here).");
  }
  const labels = url.hostname.toLowerCase().split(".");
  // A pooled endpoint and its direct endpoint reach the same database.
  labels[0] = labels[0].replace(/-pooler$/, "");
  const host = labels.join(".");
  const port = url.port || "5432";
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!database) throw new Error("The database URL has no database name (it is not echoed here).");
  return {
    host_fingerprint: sha(`${host}:${port}`),
    database_fingerprint: sha(`${host}:${port}/${database}`)
  };
}

export function fingerprintFromEnv(variableName, env = process.env) {
  if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(variableName || "")) throw new Error("Pass the NAME of an environment variable in upper case, not its value.");
  if (!env[variableName]) throw new Error(`${variableName} is not set in this shell.`);
  return fingerprintDatabaseUrl(env[variableName]);
}
