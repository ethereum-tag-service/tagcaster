/**
 * Cast text helpers for the target-data title (tagcaster-u4g).
 *
 * The title of a cast's ETS Target Metadata v0 is "@username: <excerpt>".
 * The excerpt is the cast text with whitespace runs collapsed to single
 * spaces, capped at EXCERPT_MAX_CHARS characters and cut at a word boundary
 * with a trailing "…" when cut. The whole title fits TITLE_MAX_BYTES UTF-8
 * bytes (the v0 `title` limit).
 *
 * "Characters" are grapheme clusters (Intl.Segmenter), so a cut never splits
 * a code point, a surrogate pair or an emoji sequence.
 *
 * Farcaster stores @mentions outside the cast text (fids and positions), so
 * the excerpt does not contain mentioned usernames.
 */

/** Excerpt cap in characters (grapheme clusters), the "…" included. */
export const EXCERPT_MAX_CHARS = 100;
/** ETS Target Metadata v0 `title` limit in UTF-8 bytes. */
export const TITLE_MAX_BYTES = 256;

const ELLIPSIS = "…";

const utf8 = new TextEncoder();
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function utf8ByteLength(value: string): number {
  return utf8.encode(value).length;
}

function splitGraphemes(value: string): string[] {
  return Array.from(graphemes.segment(value), (s) => s.segment);
}

// The v0 validator rejects these in `title` (metadataV0.ts hasControlCharacters).
// C0 controls, DEL and C1 controls. Line breaks and tabs are in this set; they become spaces.
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;
// Explicit bidi controls. Removed: they carry no text.
const BIDI_CONTROLS = /[؜‎‏‪-‮⁦-⁩]/g;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/**
 * Cast text as one line of plain text: lone surrogates become U+FFFD,
 * control characters become spaces, bidi controls are removed, and every
 * whitespace run (line breaks, tabs, U+2028/U+2029 included) collapses to a
 * single space. Trimmed.
 */
export function normalizeCastText(text: string): string {
  return text
    .replace(LONE_SURROGATE, "�")
    .replace(CONTROL_CHARS, " ")
    .replace(BIDI_CONTROLS, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Normalized cast text clipped to EXCERPT_MAX_CHARS + 1 characters: enough
 * to build the excerpt later and to know whether it was cut. This is what
 * tag_jobs.cast_text stores (not the whole cast). Undefined when the cast
 * has no text.
 *
 * The character past the cap is the "there was more" marker, and it must
 * survive being normalized again (buildCastTitle trims). When it is a space
 * the next character is kept too: normalized text has no double space and
 * no trailing space, so that one is never a space. The result is at most
 * EXCERPT_MAX_CHARS + 2 characters and never ends in whitespace.
 */
export function clipCastText(text: string | undefined | null): string | undefined {
  if (!text) return undefined;
  const chars = splitGraphemes(normalizeCastText(text));
  const keep = chars[EXCERPT_MAX_CHARS] === " " ? EXCERPT_MAX_CHARS + 2 : EXCERPT_MAX_CHARS + 1;
  const clipped = chars.slice(0, keep).join("");
  return clipped.length > 0 ? clipped : undefined;
}

/**
 * Fit normalized text into `maxChars` characters and `maxBytes` UTF-8 bytes.
 *
 * Text that fits is returned unchanged. Otherwise it is cut on a character
 * boundary and "…" is appended, with the "…" counted in both limits. The cut
 * moves back to the last space when that keeps at least half of what fits; a
 * longer unbroken word is cut inside the word. Returns "" when not even one
 * character fits next to the "…".
 */
export function truncateText(text: string, maxChars: number, maxBytes: number): string {
  const chars = splitGraphemes(text);
  if (chars.length <= maxChars && utf8ByteLength(text) <= maxBytes) return text;

  const byteBudget = maxBytes - utf8ByteLength(ELLIPSIS);
  let kept = 0;
  let bytes = 0;
  while (kept < chars.length && kept < maxChars - 1) {
    const next = utf8ByteLength(chars[kept]);
    if (bytes + next > byteBudget) break;
    bytes += next;
    kept++;
  }

  let head = chars.slice(0, kept);
  const midWord = kept > 0 && kept < chars.length && chars[kept] !== " " && chars[kept - 1] !== " ";
  if (midWord) {
    const lastSpace = head.lastIndexOf(" ");
    if (lastSpace > 0 && lastSpace * 2 >= kept) head = head.slice(0, lastSpace);
  }

  const cut = head.join("").trimEnd();
  return cut.length > 0 ? `${cut}${ELLIPSIS}` : "";
}

/**
 * A Farcaster username usable in a title, or undefined.
 *
 * Accepted: lowercase ASCII letters, digits, "-", "." and "_", starting with
 * a letter or digit, at most 64 characters (fnames such as "alice", ENS
 * names such as "alice.eth" or "alice.base.eth"). Anything else, including
 * Neynar's "!<fid>" placeholder for an account with no username, is no
 * username.
 */
export function normalizeUsername(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim().replace(/^@/, "");
  return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value) ? value : undefined;
}

/**
 * "@username: <excerpt>", or "Cast by @username" when there is no cast text
 * (or none of it fits). Never longer than TITLE_MAX_BYTES UTF-8 bytes.
 * `username` must come from normalizeUsername.
 */
export function buildCastTitle(username: string, castText?: string | null): string {
  const prefix = `@${username}: `;
  const text = castText ? normalizeCastText(castText) : "";
  const excerpt = text ? truncateText(text, EXCERPT_MAX_CHARS, TITLE_MAX_BYTES - utf8ByteLength(prefix)) : "";
  return excerpt ? `${prefix}${excerpt}` : `Cast by @${username}`;
}
