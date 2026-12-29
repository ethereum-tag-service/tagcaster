/**
 * Cast text segmentation for the viewer.
 *
 * Hashtag rules mirror the processor's extractor (src/utils/hashtagExtractor.ts),
 * so a hashtag links only when the processor would have extracted it:
 * - a candidate is `#` plus non-whitespace, non-`#` characters, at the start
 *   of the text or after whitespace (`Campaign#Defi` is not a hashtag);
 * - the candidate is cut at the first `@`, `/` or `\` (when that leaves at
 *   least `#X`), then trailing characters other than letters, numbers, emoji,
 *   `_` and `-` are stripped;
 * - the result must be 2 to 32 UTF-8 bytes long including `#`, contain
 *   only letters, numbers, emoji, `_` and `-`, and not be only digits, `_`
 *   and `-`;
 * - a joiner (U+200C, U+200D) must sit between two non-ASCII characters
 *   that are not joiners (ETS v2), so `#a‍b` and a tag ending in a
 *   joiner are not hashtags;
 * - its machine name is the text after `#`, lowercased.
 *
 * A valid hashtag links only when its machine name matches a tag written
 * onchain for the record (compared lowercased on both sides). Everything else,
 * including valid hashtags that were not written onchain, stays plain text.
 */

const TAG_MIN_LENGTH = 2;
const TAG_MAX_LENGTH = 32;

/** Same candidate pattern as the processor's extractHashtags. */
const HASHTAG_CANDIDATE = /(?<=^|\s)#[^\s#]+/gu;

/** http(s) URL at the start of text or after whitespace or an opening bracket. */
const URL_CANDIDATE = /(?<=^|[\s(<[{"'])https?:\/\/[^\s<>"]+/giu;

/** @username at the start of text or after whitespace. Farcaster fnames and .eth names. */
const MENTION_CANDIDATE = /(?<=^|\s)@([a-z0-9][a-z0-9-]*(?:\.eth)?)/giu;

export type Segment =
  | { kind: "text"; text: string }
  | { kind: "hashtag"; text: string; machineName: string }
  | { kind: "url"; text: string; href: string }
  | { kind: "mention"; text: string; username: string };

export type FoundHashtag = {
  /** Index of `#` in the text. */
  start: number;
  /** Exclusive end of the cleaned hashtag. */
  end: number;
  /** The cleaned hashtag as written, including `#`. */
  text: string;
  /** Lowercased text after `#`. */
  machineName: string;
};

function truncateAtWordBreakers(tag: string): string {
  const breakerIndex = tag.search(/[@/\\]/);
  return breakerIndex > 1 ? tag.slice(0, breakerIndex) : tag;
}

function stripTrailingPunctuation(tag: string): string {
  if (tag.length <= 2) return tag;
  return tag.replace(/[^\p{L}\p{N}\p{Emoji}\p{Emoji_Component}_-]+$/u, "");
}

/** Why a string is not a valid hashtag. */
export type HashtagProblem = "missing_hash" | "empty" | "too_long" | "extra_hash" | "characters" | "joiner" | "no_letter";

/** A short sentence per problem, for people. */
export const HASHTAG_PROBLEM_MESSAGES: Record<HashtagProblem, string> = {
  missing_hash: "A tag starts with #.",
  empty: "Enter a tag after the #.",
  too_long: `A tag can be at most ${TAG_MAX_LENGTH} bytes, including the #.`,
  extra_hash: "A tag has one #, at the start.",
  characters: "A tag can contain only letters, numbers, emoji, _ and -.",
  joiner: "A zero-width joiner must sit between two non-ASCII characters.",
  no_letter: "A tag can't be only numbers, _ and -.",
};

/**
 * The strict hashtag check: null when `tag` (with its leading `#`) is a hashtag
 * the processor would write, else the first rule it breaks. Nothing is stripped
 * or cut; the byte limit counts the `#`.
 */
export function hashtagProblem(tag: string): HashtagProblem | null {
  if (!tag.startsWith("#")) return "missing_hash";
  const content = tag.slice(1);
  if (content.length === 0) return "empty";
  const byteLength = new TextEncoder().encode(tag).length;
  if (byteLength < TAG_MIN_LENGTH) return "empty";
  if (byteLength > TAG_MAX_LENGTH) return "too_long";
  if (content.includes("#")) return "extra_hash";
  if (!/^[\p{L}\p{N}\p{Emoji}\p{Emoji_Component}_-]+$/u.test(content)) return "characters";
  if (!joinersAreBetweenNonAscii(content)) return "joiner";
  if (/^[\d_-]+$/.test(content)) return "no_letter";
  return null;
}

/** True when `tag` (with its leading `#`) passes the strict hashtag check. */
export function isValidHashtag(tag: string): boolean {
  return hashtagProblem(tag) === null;
}

const isJoiner = (cp: number) => cp === 0x200c || cp === 0x200d;

/**
 * True when every joiner (U+200C ZWNJ, U+200D ZWJ) has a non-ASCII,
 * non-joiner code point on both sides. ETSToken (ETS v2) rejects any other
 * joiner, and the processor drops such a tag.
 */
function joinersAreBetweenNonAscii(content: string): boolean {
  const cps = Array.from(content, (ch) => ch.codePointAt(0) ?? 0);
  const joinable = (n: number | undefined) => n !== undefined && n >= 0x80 && !isJoiner(n);
  return cps.every((cp, i) => !isJoiner(cp) || (joinable(cps[i - 1]) && joinable(cps[i + 1])));
}

/**
 * Normalizes a machine name for comparison in cast text. It lowercases every
 * letter, while ETS lowercases ASCII only: do not use it for a key that must
 * match ETS (follows use normalizeMachineName from lib/subgraph).
 */
export function normalizeMachineName(name: string): string {
  return name.replace(/^#/, "").toLowerCase();
}

/** Every hashtag the processor would extract from `text`, in order. */
export function findHashtags(text: string): FoundHashtag[] {
  const found: FoundHashtag[] = [];
  for (const match of text.matchAll(HASHTAG_CANDIDATE)) {
    const cleaned = stripTrailingPunctuation(truncateAtWordBreakers(match[0]));
    if (!isValidHashtag(cleaned)) continue;
    const start = match.index;
    found.push({
      start,
      end: start + cleaned.length,
      text: cleaned,
      machineName: cleaned.slice(1).toLowerCase(),
    });
  }
  return found;
}

/** Strips trailing punctuation from a URL, keeping a `)` that closes a `(` inside it. */
function trimUrl(raw: string): string {
  let url = raw.replace(/[.,;:!?'"]+$/u, "");
  while (url.endsWith(")")) {
    const opens = url.split("(").length - 1;
    const closes = url.split(")").length - 1;
    if (closes <= opens) break;
    url = url.slice(0, -1).replace(/[.,;:!?'"]+$/u, "");
  }
  return url;
}

type Span = { start: number; end: number; segment: Exclude<Segment, { kind: "text" }> };

/**
 * Splits cast text into plain text, onchain hashtag links, URL links and
 * mentions. Concatenating every segment's `text` returns the input unchanged.
 *
 * @param onchainMachineNames machine names of the tags written onchain for
 *   this record; a hashtag links only when it matches one of them.
 */
export function segmentCastText(text: string, onchainMachineNames: Iterable<string>): Segment[] {
  const onchain = new Map<string, string>();
  for (const name of onchainMachineNames) {
    const key = normalizeMachineName(name);
    if (!onchain.has(key)) onchain.set(key, name);
  }

  const spans: Span[] = [];

  for (const tag of findHashtags(text)) {
    const machineName = onchain.get(tag.machineName);
    if (machineName === undefined) continue;
    spans.push({ start: tag.start, end: tag.end, segment: { kind: "hashtag", text: tag.text, machineName } });
  }

  for (const match of text.matchAll(URL_CANDIDATE)) {
    const url = trimUrl(match[0]);
    if (!/^https?:\/\/[^/?#]+/iu.test(url)) continue;
    spans.push({ start: match.index, end: match.index + url.length, segment: { kind: "url", text: url, href: url } });
  }

  for (const match of text.matchAll(MENTION_CANDIDATE)) {
    const mention = match[0].replace(/-+$/u, "");
    const username = mention.slice(1).toLowerCase();
    spans.push({ start: match.index, end: match.index + mention.length, segment: { kind: "mention", text: mention, username } });
  }

  // Earliest span wins; a span overlapping an accepted one is dropped.
  spans.sort((a, b) => a.start - b.start || b.end - a.end);

  const segments: Segment[] = [];
  let cursor = 0;
  const pushText = (value: string) => {
    if (value === "") return;
    const last = segments[segments.length - 1];
    if (last?.kind === "text") last.text += value;
    else segments.push({ kind: "text", text: value });
  };

  for (const span of spans) {
    if (span.start < cursor) continue;
    pushText(text.slice(cursor, span.start));
    segments.push(span.segment);
    cursor = span.end;
  }
  pushText(text.slice(cursor));

  return segments;
}
