import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const keyIdPattern = /^[A-Za-z0-9_-]{1,32}$/;
const keyPattern = /^[0-9a-f]{64}$/i;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function payslipKeyring(env = process.env) {
  const keys = new Map();
  try {
    const configured = JSON.parse(env.ORAC_PAYSLIP_ISSUANCE_KEYS || "{}");
    if (!configured || typeof configured !== "object" || Array.isArray(configured)) return null;
    for (const [id, hex] of Object.entries(configured)) {
      if (!keyIdPattern.test(id) || typeof hex !== "string" || !keyPattern.test(hex)) return null;
      keys.set(id, Buffer.from(hex, "hex"));
    }
  } catch {
    return null;
  }
  const active = env.ORAC_PAYSLIP_ISSUANCE_ACTIVE_KEY;
  return keys.has(active) ? { active, keys } : null;
}

function binding({ batch_id, worker_id, reference, sha256, key_id }) {
  return Buffer.from(JSON.stringify(["orac-issued-payslip-v1", batch_id, worker_id, reference, sha256, key_id]));
}

export function sealIssuedPayslip({ batchId, workerId, reference, bytes, password, keyring }) {
  const issued = {
    batch_id: batchId, worker_id: workerId, reference,
    sha256: digest(bytes), pdf_base64: bytes.toString("base64"),
    key_id: keyring.active, issued_at: new Date().toISOString()
  };
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyring.keys.get(issued.key_id), iv);
  cipher.setAAD(binding(issued));
  const ciphertext = Buffer.concat([cipher.update(password, "utf8"), cipher.final()]);
  return { ...issued, password_iv: iv.toString("base64"),
    password_ciphertext: ciphertext.toString("base64"), password_tag: cipher.getAuthTag().toString("base64") };
}

export function openIssuedPayslip(issued, keyring) {
  const key = keyring.keys.get(issued.key_id);
  const bytes = Buffer.from(issued.pdf_base64, "base64");
  if (!key || digest(bytes) !== issued.sha256) throw new Error("Issued payslip unavailable.");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(issued.password_iv, "base64"), { authTagLength: 16 });
  decipher.setAAD(binding(issued));
  decipher.setAuthTag(Buffer.from(issued.password_tag, "base64"));
  const password = Buffer.concat([
    decipher.update(Buffer.from(issued.password_ciphertext, "base64")), decipher.final()
  ]).toString("utf8");
  return { bytes, password };
}
