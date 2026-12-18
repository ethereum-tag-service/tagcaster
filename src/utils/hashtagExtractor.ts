/**
 * Hashtag Extraction & Validation
 *
 * Every extracted tag passes ETSToken's checks (ETS Base Sepolia v2):
 * - Must start with #
 * - At least 2 UTF-8 bytes (including #); ETS checks bytes(tag).length
 * - No spaces allowed
 * - No additional # characters after the first
 * - Must contain at least one non-digit character (no numeric-only tags like #123)
 * - A joiner (U+200C, U+200D) only between two non-ASCII, non-joiner code
 *   points. A tag ending in a joiner is dropped, not trimmed.
 *
 * Tagcaster extraction rules (stricter than ETS):
 * - At most 32 UTF-8 bytes (including #). This is Tagcaster's own cap; v2's
 *   tagMaxStringLength is 64.
 * - Whitespace boundary: Must be preceded by whitespace or start of text
 * - Alphanumeric + emoji only: Letters, numbers, hyphens, underscores, emoji
 * - No punctuation: Reject !, ?, +, commas, quotes, etc.
 * - Not numeric-only: Must have at least one letter or emoji
 *
 * Three-tier identifier system:
 * - originalInput: Exact user input (e.g., "#BiTCOin")
 * - displayVersion: Formatted display (currently same as input)
 * - machineName: Normalized lowercase without # (e.g., "bitcoin")
 */

import type { ExtractedHashtag } from "../types/index.js";

const TAG_MIN_STRING_LENGTH = 2; // Minimum UTF-8 bytes, including # (ETSToken tagMinStringLength)
const TAG_MAX_STRING_LENGTH = 32; // Maximum UTF-8 bytes, including #: Tagcaster's cap (ETSToken v2 allows 64)

/**
 * Tests if the JavaScript engine supports lookbehind assertions.
 * Returns true if supported, false otherwise.
 *
 * Note: We use RegExp constructor here intentionally because:
 * 1. A literal lookbehind would fail to parse in unsupported environments
 * 2. The constructor allows us to catch the error gracefully
 */
function testLookbehindSupport(): boolean {
  try {
    // Must use constructor - a literal would fail to parse in unsupported environments
    // biome-ignore lint/complexity/useRegexLiterals: Intentional - need constructor to catch parse errors
    const testRegex = new RegExp("(?<=a)b");
    return testRegex.test("ab");
  } catch {
    return false;
  }
}

/** Cached result of lookbehind support check */
const LOOKBEHIND_SUPPORTED = testLookbehindSupport();

// Runtime check: Verify lookbehind support at module load time
if (!LOOKBEHIND_SUPPORTED) {
  console.error(
    "[hashtagExtractor] ERROR: This JavaScript environment does not support regex lookbehind assertions. " +
      "Hashtag extraction requires Node.js >= 10 or a modern browser (Chrome 62+, Firefox 78+, Safari 16.4+).",
  );
}

/**
 * Truncates a hashtag at word-breaking characters.
 *
 * Word breakers (@, /, \) indicate the tag should end before that character.
 * Example: "#support@company.com" → "#support"
 *
 * @param tag - The hashtag string (must include #)
 * @returns Truncated hashtag or original if no word-breaker found
 */
export function truncateAtWordBreakers(tag: string): string {
  // Find first occurrence of @, /, or \
  const breakerIndex = tag.search(/[@/\\]/);
  // Keep at least #X (2 chars minimum)
  if (breakerIndex > 1) {
    return tag.slice(0, breakerIndex);
  }
  return tag;
}

/**
 * Strips trailing punctuation from a hashtag.
 *
 * Strips ALL punctuation except hyphen and underscore (which are allowed within tags).
 * This simplified approach rejects expressive punctuation like ! and ? entirely.
 *
 * @param tag - The hashtag string (must include #)
 * @returns Hashtag with trailing punctuation stripped
 */
export function stripTrailingPunctuation(tag: string): string {
  // Guard: return early for strings too short to have meaningful trailing punctuation
  if (tag.length <= 2) {
    return tag;
  }

  // Strip all trailing punctuation except hyphen and underscore
  // Uses Unicode punctuation category \p{P} but excludes - and _
  // Also strips common symbols that aren't caught by \p{P}
  // Include \p{Emoji_Component} to preserve variation selectors for emoji (✈️, ☕️)
  return tag.replace(/[^\p{L}\p{N}\p{Emoji}\p{Emoji_Component}_-]+$/u, "");
}

const isJoiner = (cp: number) => cp === 0x200c || cp === 0x200d;

/**
 * True when every joiner (U+200C, U+200D) in `content` (the tag after "#")
 * has a non-ASCII, non-joiner code point on both sides, as ETSToken requires.
 */
export function joinersAreBetweenNonAscii(content: string): boolean {
  const cps = Array.from(content, (ch) => ch.codePointAt(0) ?? 0);
  return cps.every((cp, i) => {
    if (!isJoiner(cp)) return true;
    const before = cps[i - 1];
    const after = cps[i + 1];
    const joinable = (n: number | undefined) => n !== undefined && n >= 0x80 && !isJoiner(n);
    return joinable(before) && joinable(after);
  });
}

/**
 * Validates a hashtag according to simplified Tagcaster rules.
 *
 * Allowed characters (after #):
 * - Letters (Unicode \p{L}): a-z, A-Z, 中文, 日本語, etc.
 * - Numbers: 0-9
 * - Emoji (Unicode \p{Emoji}) with variation selectors (\p{Emoji_Component})
 * - Hyphen (-) and underscore (_)
 *
 * Rejected:
 * - All other punctuation (!, ?, +, commas, quotes, etc.)
 * - Numeric-only tags (must have at least one letter or emoji)
 * - Too short (<2 UTF-8 bytes) or too long (>32 UTF-8 bytes), including #
 * - A joiner (ZWJ) that is not between two non-ASCII characters (ETS v2)
 *
 * @param tag - The hashtag string to validate (should include #)
 * @returns true if valid according to Tagcaster rules
 */
export function isValidHashtag(tag: string): boolean {
  // Length bounds in UTF-8 bytes, as ETSToken measures them. A CJK character is 3 bytes.
  const byteLength = Buffer.byteLength(tag, "utf8");
  if (byteLength < TAG_MIN_STRING_LENGTH || byteLength > TAG_MAX_STRING_LENGTH) {
    return false;
  }

  // Must start with #
  if (!tag.startsWith("#")) {
    return false;
  }

  const content = tag.slice(1); // Remove # prefix

  // Content must not be empty
  if (content.length === 0) {
    return false;
  }

  // Only allow: letters, numbers, emoji, hyphen, underscore
  // No spaces, no #, no other punctuation
  // Note: \p{Emoji} includes # and digits, so we explicitly exclude # first
  // Include \p{Emoji_Component} for variation selectors (✈️, ☕️)
  if (content.includes("#")) {
    return false;
  }
  if (!/^[\p{L}\p{N}\p{Emoji}\p{Emoji_Component}_-]+$/u.test(content)) {
    return false;
  }

  // ETSToken (ETS v2) accepts a joiner (U+200C ZWNJ, U+200D ZWJ) only between
  // two non-ASCII code points that are not joiners (emoji ZWJ sequences, Indic
  // scripts). Anywhere else it reverts DisallowedCharacterInTag.
  if (!joinersAreBetweenNonAscii(content)) {
    return false;
  }

  // Reject numeric-only (must have at least one letter or emoji)
  // \p{L} = Unicode letters, \p{Emoji} = emoji (excluding digits which are in both \p{N} and sometimes \p{Emoji})
  if (/^[\d_-]+$/.test(content)) {
    return false;
  }

  return true;
}

/**
 * Normalizes a hashtag into the three-tier identifier system.
 *
 * Matches the Solidity normalization:
 * - __lower() converts A-Z (0x41-0x5A) to a-z by adding 32
 * - machineName is the normalized version for uniqueness
 *
 * @param tag - The hashtag string (must include #)
 * @returns Normalized hashtag with all three identifiers
 */
export function normalizeHashtag(tag: string): Omit<ExtractedHashtag, "position"> {
  const originalInput = tag;

  // displayVersion - for now, keep as-is (can enhance with title case later)
  const displayVersion = tag;

  // machineName - remove # prefix and lowercase
  // This matches the Solidity __lower() function which only handles ASCII A-Z
  const machineName = tag.slice(1).toLowerCase();

  return {
    originalInput,
    displayVersion,
    machineName,
  };
}

/**
 * The identity ETS gives a tag string: ETS lowercases ASCII A-Z only
 * (StringHelpers.__lower) and derives the tag id from the result. Two tags
 * with the same key are the same tag onchain, and ETS rejects an input that
 * repeats one (DuplicateTagInInput). Non-ASCII letters are left as they are,
 * as in the contract.
 */
export function tagIdentityKey(tag: string): string {
  return tag.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/**
 * Drop repeats of the same tag (by tagIdentityKey), keeping the first
 * spelling and the original order.
 */
export function dedupeTagStrings(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of tags) {
    const key = tagIdentityKey(tag);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

/**
 * Validates and normalizes a hashtag in one call.
 *
 * @param tag - The hashtag string to validate and normalize
 * @returns Normalized hashtag or null if invalid
 */
export function validateAndNormalize(tag: string): Omit<ExtractedHashtag, "position"> | null {
  if (!isValidHashtag(tag)) {
    return null;
  }
  return normalizeHashtag(tag);
}

/**
 * Cleans a raw hashtag match by applying Tagcaster filtering rules.
 *
 * Process:
 * 1. Truncate at word-breakers (@, /, \)
 * 2. Strip trailing punctuation (except ! ? and repeated chars)
 *
 * @param rawTag - The raw hashtag string from regex match
 * @returns Cleaned hashtag string
 */
export function cleanHashtag(rawTag: string): string {
  let tag = rawTag;

  // Step 1: Truncate at word-breakers
  tag = truncateAtWordBreakers(tag);

  // Step 2: Strip trailing punctuation
  tag = stripTrailingPunctuation(tag);

  return tag;
}

/**
 * Extracts all valid ETS-compliant hashtags from text.
 *
 * Process:
 * 1. Find potential hashtags with whitespace boundary (or start of text)
 * 2. Clean each match (truncate at word-breakers, strip trailing punctuation)
 * 3. Validate against ETS rules
 * 4. Normalize to the three-tier system
 * 5. Include position for reference
 * 6. Return a repeated tag once (first spelling, by tagIdentityKey)
 *
 * @param text - The text content to extract hashtags from
 * @returns Array of extracted and normalized hashtags
 */
export function extractHashtags(text: string): ExtractedHashtag[] {
  if (!text || typeof text !== "string") {
    if (process.env.NODE_ENV === "development" && text !== null && text !== undefined) {
      console.debug("[hashtagExtractor] extractHashtags received non-string input:", typeof text);
    }
    return [];
  }

  // Find potential hashtags - requires whitespace or start of text before #
  // Uses lookbehind (?<=^|\s) to ensure proper word boundary
  // Supports Unicode (Chinese, emoji, etc.) - matches ETS contract validation
  const hashtagRegex = /(?<=^|\s)#[^\s#]+/gu;
  const matches = [...text.matchAll(hashtagRegex)];

  const extracted: ExtractedHashtag[] = [];
  // A tag repeated in the text (same spelling or another ASCII case) is
  // returned once, at its first position: ETS rejects an input that repeats a tag.
  const seenKeys = new Set<string>();

  for (const match of matches) {
    // match.index should always be defined for matchAll, but TypeScript types it as possibly undefined
    const position = match.index ?? 0;
    if (match.index === undefined && process.env.NODE_ENV === "development") {
      console.debug("[hashtagExtractor] match.index was undefined, defaulting to 0 for:", match[0]);
    }

    // Clean the raw match (truncate at word-breakers, strip trailing punctuation)
    const cleanedTag = cleanHashtag(match[0]);

    // Validate against ETS rules
    if (isValidHashtag(cleanedTag)) {
      const key = tagIdentityKey(cleanedTag);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const normalized = normalizeHashtag(cleanedTag);
      extracted.push({
        ...normalized,
        position,
      });
    }
  }

  return extracted;
}

/**
 * Counts the number of valid hashtags in text.
 *
 * Returns only the count without constructing the full ExtractedHashtag objects.
 * Uses the same extraction and validation logic as extractHashtags for consistency.
 *
 * @param text - The text content to count hashtags in
 * @returns Number of valid ETS-compliant hashtags
 */
export function countHashtags(text: string): number {
  if (!text || typeof text !== "string") {
    return 0;
  }

  // Use the same whitespace-boundary regex as extractHashtags
  const hashtagRegex = /(?<=^|\s)#[^\s#]+/gu;
  const matches = [...text.matchAll(hashtagRegex)];

  return matches.filter((match) => isValidHashtag(cleanHashtag(match[0]))).length;
}

/**
 * Checks if text contains any valid hashtags.
 *
 * Uses the same extraction logic as extractHashtags for consistency.
 *
 * @param text - The text content to check
 * @returns true if at least one valid hashtag is found
 */
export function hasHashtags(text: string): boolean {
  if (!text || typeof text !== "string") {
    return false;
  }

  // Use the same whitespace-boundary regex as extractHashtags
  const hashtagRegex = /(?<=^|\s)#[^\s#]+/gu;
  const matches = [...text.matchAll(hashtagRegex)];

  return matches.some((match) => isValidHashtag(cleanHashtag(match[0])));
}
