// SERVER-ONLY. Part of the subgraph data layer; do not import from client components.

/**
 * Feed cursor: the last record's timestamp, plus its id as a tie-break
 * (records can share a timestamp). The next page is every record with
 * `timestamp < t`, or `timestamp == t and id < id`. That matches the
 * subgraph's order: `orderBy: timestamp, orderDirection: desc` sorts ties by
 * id (a string) in the same direction.
 *
 * Encoded as base64url of `<timestamp>.<id>`: opaque and URL-safe.
 */
export type Cursor = { timestamp: string; id: string };

const TIMESTAMP_RE = /^(0|[1-9][0-9]{0,15})$/;
const ID_RE = /^[0-9A-Za-z]{1,128}$/;
const ENCODED_RE = /^[A-Za-z0-9_-]{1,256}$/;

export function encodeCursor(cursor: Cursor): string {
  if (!isValid(cursor)) throw new Error("encodeCursor: invalid cursor");
  return Buffer.from(`${cursor.timestamp}.${cursor.id}`, "utf8").toString("base64url");
}

/** encodeCursor for values that came from the subgraph: null instead of a throw. */
export function tryEncodeCursor(cursor: Cursor): string | null {
  return isValid(cursor) ? encodeCursor(cursor) : null;
}

/** Decode and validate. Returns null for anything that is not a cursor this module wrote. */
export function decodeCursor(encoded: string): Cursor | null {
  if (typeof encoded !== "string" || !ENCODED_RE.test(encoded)) return null;
  const raw = Buffer.from(encoded, "base64url").toString("utf8");
  const dot = raw.indexOf(".");
  if (dot < 0) return null;
  const cursor = { timestamp: raw.slice(0, dot), id: raw.slice(dot + 1) };
  if (!isValid(cursor)) return null;
  // Reject non-canonical encodings so one position has one cursor string.
  if (encodeCursor(cursor) !== encoded) return null;
  return cursor;
}

function isValid(c: Cursor): boolean {
  return TIMESTAMP_RE.test(c.timestamp) && ID_RE.test(c.id);
}
