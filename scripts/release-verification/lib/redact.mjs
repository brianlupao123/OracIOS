// Secret hygiene shared by the release checker and the staging acceptance harness.
// Findings never contain the offending value: only a JSON path and a reason.

const VALUE_PATTERNS = [
  ["database URL", /\bpostgres(?:ql)?:\/\/[^\s"']+/i],
  ["URL with credentials", /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@"']+:[^\s/@"']+@[^\s"']+/i],
  ["bearer token", /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/i],
  ["JWT", /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/],
  ["Fly token", /\b(?:FlyV1\s+\S{8,}|fo1_[A-Za-z0-9_-]{10,})/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{20,}/],
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/]
];

const SECRET_KEY = /(password|passwd|passphrase|(?:^|[_-])pass(?:$|[_-])|(?:^|[_-])pwd(?:$|[_-])|secret|token|api[-_]?key|private[-_]?key|authorization|cookie|jwt|credential|database[-_]?url|connection[-_]?string)/i;
// Names that describe a secret without holding one (for example secrets_present or token_ref).
const SAFE_KEY_SUFFIX = /(?:_ref|_id|_names?|_present|_fingerprint|_digest|_count|_by)$/i;

export const REDACTED = "[REDACTED]";

export function looksLikeSecretKey(key) {
  return SECRET_KEY.test(key) && !SAFE_KEY_SUFFIX.test(key);
}

export function findSecretLeaks(value, path = "$") {
  const leaks = [];
  if (typeof value === "string") {
    for (const [reason, pattern] of VALUE_PATTERNS) {
      if (pattern.test(value)) leaks.push({ path, reason });
    }
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => leaks.push(...findSecretLeaks(item, `${path}[${index}]`)));
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      const here = `${path}.${key}`;
      if (looksLikeSecretKey(key) && item !== null && item !== false && item !== "" && typeof item !== "object") {
        // Booleans such as password_set_by_tool: false are statements, not secrets.
        if (typeof item !== "boolean") leaks.push({ path: here, reason: "secret-named field holds a value" });
      }
      leaks.push(...findSecretLeaks(item, here));
    }
  }
  return leaks;
}

export function redactText(text) {
  let out = String(text);
  for (const [, pattern] of VALUE_PATTERNS) {
    out = out.replace(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`), REDACTED);
  }
  return out;
}

export function redactDeep(value) {
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map(redactDeep);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key,
      looksLikeSecretKey(key) && typeof item === "string" && item !== "" ? REDACTED : redactDeep(item)
    ]));
  }
  return value;
}
