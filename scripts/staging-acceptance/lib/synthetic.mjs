// Deterministic synthetic fixtures. Everything is fictional: tiny generated images, made-up SHAs, no real people.
import { sha256Hex } from "./provenance.mjs";
import { FICTIONAL_JOB, READ_REFUSAL_STEPS, ROLE_NAMES, WORKFLOW_DEFINITIONS } from "./roles.mjs";

export const SYNTHETIC = Object.freeze({
  now: "2026-12-18T10:00:00Z",
  candidate: "0123456789abcdef0123456789abcdef01234567",
  previousProduction: "fedcba9876543210fedcba9876543210fedcba98",
  stagingAppHost: "orac-operations-api-staging.fly.dev",
  productionAppHost: "orac-operations-api.fly.dev"
});

const TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function adler32(buffer) {
  let a = 1;
  let b = 0;
  for (const byte of buffer) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** A valid 1x1 PNG whose text chunk carries the label, so each file has its own hash. Uses a stored deflate block: no zlib variance. */
export function makeSyntheticPng(label) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8; // bit depth
  header[9] = 0; // greyscale
  const raw = Buffer.from([0x00, 0x80]); // filter byte + one pixel
  const adler = Buffer.alloc(4);
  adler.writeUInt32BE(adler32(raw));
  const stored = Buffer.concat([Buffer.from([0x78, 0x01, 0x01, raw.length, 0x00, ~raw.length & 0xff, 0xff]), raw, adler]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("tEXt", Buffer.from(`Comment\0SYNTHETIC FICTIONAL FIXTURE ${label}`, "latin1")),
    chunk("IDAT", stored),
    chunk("IEND", Buffer.alloc(0))
  ]);
}

const slug = (role) => role.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export function syntheticScreenshotFiles() {
  const files = new Map();
  for (const role of ROLE_NAMES) {
    for (const step of READ_REFUSAL_STEPS) files.set(`${slug(role)}-${step.replace("_", "-")}.png`, makeSyntheticPng(`${role} ${step}`));
    if (WORKFLOW_DEFINITIONS[role]) files.set(`${slug(role)}-workflow.png`, makeSyntheticPng(`${role} workflow`));
  }
  return files;
}

function shot(role, step, fileName, bytes, minute) {
  return {
    kind: "screenshot",
    id: `SHOT-${slug(role)}-${step.replace(/[^a-z]/g, "")}`,
    file: fileName,
    sha256: sha256Hex(bytes),
    captured_at: `2026-12-18T08:${String(minute).padStart(2, "0")}:00Z`,
    captured_by: "Fictional Supervisor",
    role,
    environment: "staging",
    candidate_sha: SYNTHETIC.candidate,
    step
  };
}

/** options.workflowRoles: roles to show as completed. options.omitWorkflowFor: roles left not_run. */
export function buildSyntheticMatrix({ workflowRoles = Object.keys(WORKFLOW_DEFINITIONS) } = {}) {
  const files = syntheticScreenshotFiles();
  const roles = {};
  ROLE_NAMES.forEach((role, index) => {
    const evidence = READ_REFUSAL_STEPS.map((step, i) => {
      const name = `${slug(role)}-${step.replace("_", "-")}.png`;
      return shot(role, step, name, files.get(name), (index * 4 + i) % 60);
    });
    const done = workflowRoles.includes(role) && WORKFLOW_DEFINITIONS[role];
    const workflowName = `${slug(role)}-workflow.png`;
    roles[role] = {
      account_alias: `UAT ${role} (fictional)`,
      read_refusal: { signin: "passed", permitted_read: "passed", refusal: "passed", evidence },
      workflow: done
        ? { status: "passed", scenario: FICTIONAL_JOB.id, evidence: [shot(role, "workflow:fictional-client-job", workflowName, files.get(workflowName), (index * 4 + 3) % 60)] }
        : { status: "not_run", scenario: WORKFLOW_DEFINITIONS[role] ? FICTIONAL_JOB.id : null, evidence: [] }
    };
  });
  return { schema: "orac-role-evidence/1", synthetic: true, environment: "staging", candidate_sha: SYNTHETIC.candidate, api_build: "fictional", roles };
}

/** A matrix shaped like the HANDOFF.md statements: attested only, no screenshots, six workflows reported complete. */
export function buildHandoffBaselineMatrix() {
  const candidate = "97a1de408c8e94e33c1fcc164f1e605aed78dd74";
  const attest = (statement) => ({ kind: "attestation", source: "HANDOFF.md", attested_by: "operator report in HANDOFF.md", statement });
  const roles = {};
  for (const role of ROLE_NAMES) {
    roles[role] = {
      account_alias: `staging ${role} account`,
      read_refusal: {
        signin: "passed", permitted_read: "passed", refusal: "passed",
        evidence: READ_REFUSAL_STEPS.map((step) => ({ ...attest("Authentication, one permitted read and one permission refusal passed on staging."), step }))
      },
      workflow: WORKFLOW_DEFINITIONS[role]
        ? { status: "passed", scenario: FICTIONAL_JOB.id, evidence: [{ ...attest("Fictional Q-0028 / JOB-0010 / ORAC-UAT-INV-181226 job passed on staging."), step: "workflow:fictional-client-job" }] }
        : { status: "not_run", scenario: null, evidence: [] }
    };
  }
  return { schema: "orac-role-evidence/1", environment: "staging", candidate_sha: candidate, api_build: "v74", note: "Transcribed from HANDOFF.md. No screenshots were in the pack, so every item is attested, not evidenced.", roles };
}

/** Compact JSON: nested levels below maxDepth are written on one line (one evidence entry per line). */
export function stringifyCompact(value, maxDepth = 4, depth = 0) {
  if (depth >= maxDepth || value === null || typeof value !== "object") return JSON.stringify(value);
  const pad = "  ".repeat(depth + 1);
  const end = "  ".repeat(depth);
  if (Array.isArray(value)) {
    if (!value.length) return "[]";
    return `[\n${value.map((item) => pad + stringifyCompact(item, maxDepth, depth + 1)).join(",\n")}\n${end}]`;
  }
  const entries = Object.entries(value);
  if (!entries.length) return "{}";
  return `{\n${entries.map(([key, item]) => `${pad}${JSON.stringify(key)}: ${stringifyCompact(item, maxDepth, depth + 1)}`).join(",\n")}\n${end}}`;
}
