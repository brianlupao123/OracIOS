// Minimal argument parser. Secrets must never arrive on a command line, so any
// option that is named like one, or whose value looks like one, is refused.
import { findSecretLeaks } from "./redact.mjs";

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
  }
}

const FORBIDDEN_NAME = /(pass(?:word|wd)?|secret|token|api-?key|database-?url|connection-?string|authorization|credential|cookie)/i;

/**
 * @param {string[]} argv
 * @param {{flags?: string[], options?: string[]}} spec names without the leading dashes
 */
export function parseArgs(argv, { flags = [], options = [] } = {}) {
  const flagSet = new Set(flags);
  const optionSet = new Set(options);
  const result = { flags: new Set(), values: {}, positional: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      result.positional.push(token);
      continue;
    }
    const eq = token.indexOf("=");
    const name = token.slice(2, eq === -1 ? undefined : eq);
    if (FORBIDDEN_NAME.test(name)) {
      throw new UsageError(`--${name} is refused: secrets and passwords are never accepted as arguments. Use the normal ORAC setup flow or your secret store.`);
    }
    if (flagSet.has(name)) {
      if (eq !== -1) throw new UsageError(`--${name} does not take a value.`);
      result.flags.add(name);
      continue;
    }
    if (!optionSet.has(name)) throw new UsageError(`Unknown option --${name}.`);
    let value;
    if (eq !== -1) value = token.slice(eq + 1);
    else {
      value = argv[i + 1];
      i += 1;
    }
    if (value === undefined || value.startsWith("--")) throw new UsageError(`--${name} needs a value.`);
    if (findSecretLeaks(value).length) throw new UsageError(`The value for --${name} looks like a secret and was not accepted.`);
    result.values[name] = value;
  }
  return result;
}
