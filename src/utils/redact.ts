/**
 * Keeps secrets out of log lines.
 *
 * viem error messages contain the transport URL, and an Alchemy URL carries the
 * API key as a path segment. The logger runs every string it writes through
 * `redactSecrets`, so a failed RPC call cannot print the key.
 */

const REDACTED = "[redacted]";

/** `…alchemy.com/v2/<key>` and `…alchemyapi.io/v2/<key>`: the key is the path segment after `/v2/`. */
const ALCHEMY_URL_KEY = /((?:https?|wss?):\/\/[^\s"'<>]*alchemy(?:api)?\.(?:com|io)\/v2\/)[^\s"'<>/?#]+/gi;

/** Env vars whose values must never be logged. Short values are skipped: replacing them would garble ordinary text. */
const SECRET_ENV_VARS = ["ALCHEMY_API_KEY", "NEYNAR_API_KEY", "TAGCASTER_SIGNER_KEY", "TAGCASTER_SUBMITTER_KEY", "TOPUP_FUNDER_KEY"];
const MIN_SECRET_LENGTH = 16;
const MAX_DEPTH = 6;

function secretValues(): string[] {
  const values: string[] = [];
  for (const name of SECRET_ENV_VARS) {
    const raw = process.env[name]?.trim();
    if (!raw) continue;
    const value = raw.startsWith("0x") ? raw.slice(2) : raw;
    if (value.length >= MIN_SECRET_LENGTH) values.push(value);
  }
  return values;
}

/** Replaces Alchemy URL keys and the values of the secret env vars with `[redacted]`. */
export function redactSecrets(text: string): string {
  let out = text.replace(ALCHEMY_URL_KEY, `$1${REDACTED}`);
  for (const value of secretValues()) {
    if (out.includes(value)) out = out.split(value).join(REDACTED);
  }
  return out;
}

/**
 * `redactSecrets` over every string in a log object. Returns the input itself
 * when nothing changed. An Error with a secret in it becomes a plain
 * `{ name, message, stack }` object.
 */
export function redactDeep<T>(value: T, depth = 0): T {
  if (typeof value === "string") return redactSecrets(value) as T;
  if (value === null || typeof value !== "object" || depth >= MAX_DEPTH) return value;

  if (value instanceof Error) {
    const message = redactSecrets(value.message);
    const stack = value.stack === undefined ? undefined : redactSecrets(value.stack);
    if (message === value.message && stack === value.stack) return value;
    return { name: value.name, message, stack } as T;
  }

  if (Array.isArray(value)) {
    let changed = false;
    const items = value.map((item) => {
      const next = redactDeep(item, depth + 1);
      if (next !== item) changed = true;
      return next;
    });
    return (changed ? items : value) as T;
  }

  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;

  let changed = false;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const next = redactDeep(item, depth + 1);
    if (next !== item) changed = true;
    result[key] = next;
  }
  return (changed ? result : value) as T;
}
