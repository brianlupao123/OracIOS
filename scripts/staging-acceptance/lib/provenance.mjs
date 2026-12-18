// Screenshot provenance: an entry is only "verified" when the file exists locally, looks like an image
// and its SHA-256 equals the recorded one. Without a local file the entry stays "declared".
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { READ_REFUSAL_STEPS } from "./roles.mjs";

const SHA256 = /^[0-9a-f]{64}$/;
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(?:png|jpe?g|webp)$/i;
const SHA40 = /^[0-9a-f]{40}$/;
const MAX_BYTES = 20 * 1024 * 1024;
const ISO = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) && !Number.isNaN(Date.parse(value));

export function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

export function detectImageType(buffer) {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "jpeg";
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString("latin1") === "RIFF" && buffer.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  return null;
}

function validStep(step, workflowIds) {
  return READ_REFUSAL_STEPS.includes(step) || (typeof step === "string" && step.startsWith("workflow:") && workflowIds.has(step.slice(9)));
}

/**
 * @returns {{errors: string[], verified: boolean}} verified=true only when the local file proves the hash.
 */
export function checkScreenshot(entry, context) {
  const { role, candidateSha, environment, now, evidenceDir, workflowIds = new Set(["fictional-client-job"]) } = context;
  const errors = [];
  const label = `${role} ${entry?.id ?? "screenshot"}`;
  if (!entry || typeof entry !== "object") return { errors: [`${label}: entry is not an object`], verified: false };
  if (!entry.id) errors.push(`${label}: id is required`);
  if (typeof entry.file !== "string" || !FILE_NAME.test(entry.file)) errors.push(`${label}: file must be a bare image file name (png, jpg or webp)`);
  if (typeof entry.sha256 !== "string" || !SHA256.test(entry.sha256) || /^(.)\1+$/.test(entry.sha256)) errors.push(`${label}: sha256 must be a real 64-character hash`);
  if (!ISO(entry.captured_at)) errors.push(`${label}: captured_at must be an ISO timestamp`);
  else if (Date.parse(entry.captured_at) > now.getTime()) errors.push(`${label}: captured_at is in the future`);
  if (!entry.captured_by || typeof entry.captured_by !== "string") errors.push(`${label}: captured_by is required`);
  if (entry.role !== role) errors.push(`${label}: screenshot role "${entry.role}" does not match the ${role} record`);
  if (entry.environment !== environment) errors.push(`${label}: environment "${entry.environment}" must be "${environment}"`);
  if (!SHA40.test(entry.candidate_sha || "")) errors.push(`${label}: candidate_sha is required`);
  else if (entry.candidate_sha !== candidateSha) errors.push(`${label}: screenshot was taken at ${entry.candidate_sha.slice(0, 7)}, not the candidate ${candidateSha.slice(0, 7)}`);
  if (!validStep(entry.step, workflowIds)) errors.push(`${label}: step must be signin, permitted_read, refusal or workflow:<id>`);
  let verified = false;
  if (evidenceDir && !errors.length) {
    const full = path.join(evidenceDir, entry.file);
    try {
      const info = lstatSync(full);
      if (info.isSymbolicLink() || !info.isFile()) errors.push(`${label}: ${entry.file} is not a regular file`);
      else if (info.size === 0 || info.size > MAX_BYTES) errors.push(`${label}: ${entry.file} has an unusable size`);
      else {
        const bytes = readFileSync(full);
        if (!detectImageType(bytes)) errors.push(`${label}: ${entry.file} is not a PNG, JPEG or WebP image`);
        else if (sha256Hex(bytes) !== entry.sha256) errors.push(`${label}: ${entry.file} does not match its recorded sha256`);
        else verified = true;
      }
    } catch {
      errors.push(`${label}: ${entry.file} was not found in the evidence directory`);
    }
  }
  return { errors, verified };
}

export function checkAttestation(entry, role) {
  const errors = [];
  if (!entry.source || typeof entry.source !== "string") errors.push(`${role}: attestation needs a source`);
  if (!entry.attested_by || typeof entry.attested_by !== "string") errors.push(`${role}: attestation needs attested_by`);
  return errors;
}
