// SERVER-ONLY. Part of the subgraph data layer; do not import from client components.

// The processor writes every target as this URL (src/handlers/castProcessor.ts buildCastUrl).
const CAST_TARGET_RE = /^https:\/\/warpcast\.com\/~\/conversations\/(0x[0-9a-fA-F]{40})$/;

/** The cast hash (lowercase) in a Tagcaster target URI, or null if the URI has another shape. */
export function parseCastHash(targetURI: unknown): string | null {
  if (typeof targetURI !== "string") return null;
  const m = CAST_TARGET_RE.exec(targetURI);
  return m ? m[1].toLowerCase() : null;
}
