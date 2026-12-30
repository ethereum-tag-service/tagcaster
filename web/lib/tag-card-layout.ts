/**
 * Text for the tag cards (`lib/og-card.tsx`, `TagCard`): the cast-count chip, the Farcaster card's tagline, and
 * the tag's size and line breaks. Pure: no fetch, no file reads, so tests can run every rule.
 */

/**
 * The count the chip shows: rounded down to 10s under 100, to 50s under 1,000, then to 100s. Null under 10 (no
 * chip), and for anything that is not a whole number of casts.
 */
export function roundedCastCount(count: number): number | null {
  if (!Number.isSafeInteger(count) || count < 10) return null;
  const step = count < 100 ? 10 : count < 1000 ? 50 : 100;
  return Math.floor(count / step) * step;
}

/** "300+ casts", "1,200+ casts", or null when the chip is hidden (`roundedCastCount`). */
export function castCountLabel(count: number | null): string | null {
  const rounded = count === null ? null : roundedCastCount(count);
  return rounded === null ? null : `${rounded.toLocaleString("en-US")}+ casts`;
}

/** The Farcaster card's taglines, A to F (owner-approved, tagcaster-88r.41). */
export const TAGLINES = [
  "Follow it, and its casts come to you.",
  "You follow people. Now follow this.",
  "Don't just tag it. Follow it.",
  "The hashtag is back. Follow this one.",
  "Your people are in here.",
  "Go on. Follow this hashtag.",
] as const;

/** Index of E, "Your people are in here.": shown only with the count chip. */
const TAGLINE_E = 4;

/** The link preview's line. The website has no follow button, so no follow line goes there. */
export const LINK_PREVIEW_LINE = "See what people on Farcaster are saying.";

/** FNV-1a, 32-bit, over the UTF-8 bytes: the same number for the same name, in every process. */
export function stableHash(text: string): number {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/**
 * The Farcaster card's tagline for a tag: picked by `stableHash(machineName)`, so a tag keeps its line across
 * renders, caches and deployments. E needs the chip: a tag that hashes to E and has no chip gets one of the other
 * five, picked by the same hash. Only such a tag's line changes, when its chip appears or goes.
 */
export function taglineFor(machineName: string, hasChip: boolean): string {
  const hash = stableHash(machineName);
  const index = hash % TAGLINES.length;
  if (index !== TAGLINE_E || hasChip) return TAGLINES[index];
  const others = TAGLINES.filter((_, i) => i !== TAGLINE_E);
  return others[hash % others.length];
}

// ---------------------------------------------------------------------------
// Glyph widths

/** Width of one grapheme cluster in em. */
export type AdvanceEm = (grapheme: string) => number;

/** Map from code point to advance width in em, read from a TrueType file's `cmap` (format 4) and `hmtx` tables. */
export function readAdvances(font: Uint8Array): Map<number, number> {
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength);
  const u16 = (at: number) => view.getUint16(at);
  const tables = new Map<string, number>();
  for (let i = 0, n = u16(4); i < n; i++) {
    const record = 12 + 16 * i;
    const tag = String.fromCharCode(font[record], font[record + 1], font[record + 2], font[record + 3]);
    tables.set(tag, view.getUint32(record + 8));
  }
  const head = tables.get("head");
  const hhea = tables.get("hhea");
  const hmtx = tables.get("hmtx");
  const cmap = tables.get("cmap");
  if (head === undefined || hhea === undefined || hmtx === undefined || cmap === undefined) {
    throw new Error("Font lacks a head, hhea, hmtx or cmap table");
  }
  const unitsPerEm = u16(head + 18);
  const metrics = u16(hhea + 34);
  const advance = (glyph: number) => u16(hmtx + 4 * Math.min(glyph, metrics - 1)) / unitsPerEm;

  let subtable: number | null = null;
  for (let i = 0, n = u16(cmap + 2); i < n; i++) {
    const record = cmap + 4 + 8 * i;
    const platform = u16(record);
    const encoding = u16(record + 2);
    const at = cmap + view.getUint32(record + 4);
    if (u16(at) === 4 && ((platform === 3 && encoding === 1) || platform === 0)) subtable = at;
  }
  if (subtable === null) throw new Error("Font has no Unicode BMP cmap (format 4)");
  const segments = u16(subtable + 6) / 2;
  const ends = subtable + 14;
  const starts = ends + 2 * segments + 2;
  const deltas = starts + 2 * segments;
  const rangeOffsets = deltas + 2 * segments;
  const widths = new Map<number, number>();
  for (let s = 0; s < segments; s++) {
    const start = u16(starts + 2 * s);
    const end = u16(ends + 2 * s);
    const delta = u16(deltas + 2 * s);
    const rangeOffset = u16(rangeOffsets + 2 * s);
    for (let code = start; code <= end && code !== 0xffff; code++) {
      let glyph: number;
      if (rangeOffset === 0) glyph = (code + delta) & 0xffff;
      else {
        glyph = u16(rangeOffsets + 2 * s + rangeOffset + 2 * (code - start));
        if (glyph !== 0) glyph = (glyph + delta) & 0xffff;
      }
      if (glyph !== 0) widths.set(code, advance(glyph));
    }
  }
  return widths;
}

// ---------------------------------------------------------------------------
// Right-to-left names
// ---------------------------------------------------------------------------

/**
 * The Unicode ranges whose characters default to right-to-left (bidi class R or AL): Hebrew, Arabic, Syriac,
 * Thaana, N'Ko, Samaritan, Mandaic and the Arabic supplements and extensions (U+0590 to U+08FF); the Hebrew and
 * Arabic presentation forms (U+FB1D to U+FDFF, U+FE70 to U+FEFE); the right-to-left blocks outside the BMP
 * (U+10800 to U+10FFF: Phoenician, Kharoshthi, Avestan, Old Turkic, Hanifi Rohingya, Yezidi and others; U+1E800
 * to U+1EFFF: Mende Kikakui, Adlam, the Arabic mathematical letters).
 */
const RTL_RANGE_RE = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFE\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
/**
 * Characters in those ranges that are not strong: marks (nonspacing), digits (Arabic-Indic numbers) and format
 * characters (the Arabic number signs).
 */
const NOT_STRONG_RE = /[\p{M}\p{N}\p{Cf}]/u;
/** Format characters that are strong right-to-left: ALM (U+061C) and RLM (U+200F). */
const RTL_MARKS = new Set(["\u061C", "\u200F"]);

/**
 * Whether the name has a strong right-to-left character. next/og has no bidi support: it draws such a name left
 * to right in stored order, so its letters read reversed (and Arabic fails to draw at all). Such a tag's image
 * is the site card (`tagCardContent`).
 */
export function hasStrongRtl(name: string): boolean {
  for (const char of name) {
    if (RTL_MARKS.has(char)) return true;
    if (RTL_RANGE_RE.test(char) && !NOT_STRONG_RE.test(char)) return true;
  }
  return false;
}

const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/** A cluster drawn as one emoji image: a pictograph or a flag (regional indicators). */
const EMOJI_RE = /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u;
/**
 * A keycap (1️⃣: digit, U+FE0F, U+20E3). next/og (16.4) recognizes it as an emoji and fetches its image, but
 * draws the image only when the keycap starts the text; after other characters (always so on the first line,
 * which starts with "#") it draws the digit and a missing-glyph box for each of the other two characters. The
 * measure is that wider form, which also covers a later line that starts with a keycap (drawn as a 1.2 em image).
 */
const KEYCAP_RE = /\u{20E3}/u;
/** Marks that take no width of their own (nonspacing, enclosing); spacing marks (Mc) do. */
const ZERO_WIDTH_MARK_RE = /^[\p{Mn}\p{Me}]$/u;

/** Width of a full-width Japanese, Chinese or Korean character: next/og draws them from Noto Sans, 1 em each. */
const CJK_EM = 1;
/** Width of an emoji, drawn as an image a little wider than 1 em. */
const EMOJI_EM = 1.2;
/** Width of any other character the bundled fonts lack: at least the display font's widest glyph (1.014 em). */
const OTHER_EM = 1.02;
/** Arabic ligature words (U+FDF0 to U+FDFF, e.g. ﷽): one character, several em wide. */
const LIGATURE_WORD_EM = 5;
/** A character beyond the BMP that is neither CJK nor emoji (cuneiform, hieroglyphs): can be wider than 1 em. */
const ASTRAL_EM = 2;

/**
 * Grapheme widths from the display font's files, in fallback order (the first file that has a character wins, as
 * in `fontFamily`). A cluster the files have as one character (NFC) takes that glyph's width; an emoji cluster one
 * emoji's; anything else the sum of its characters: a glyph's width when the files have it, nothing for a
 * nonspacing or enclosing mark, and for characters next/og draws from elsewhere an upper bound. The tag's box is
 * also clipped (`TagCard`), so a character wider than its bound cannot paint outside it.
 */
export function advanceFromTables(tables: readonly Map<number, number>[]): AdvanceEm {
  const lookup = (code: number) => {
    for (const table of tables) {
      const width = table.get(code);
      if (width !== undefined) return width;
    }
    return undefined;
  };
  const fallback = (char: string, code: number) => {
    if (ZERO_WIDTH_MARK_RE.test(char)) return 0;
    if (CJK_RE.test(char)) return CJK_EM;
    if (code >= 0xfdf0 && code <= 0xfdff) return LIGATURE_WORD_EM;
    if (code > 0xffff) return ASTRAL_EM;
    return OTHER_EM;
  };
  return (grapheme) => {
    const composed = grapheme.normalize("NFC");
    const chars = [...composed];
    const whole = chars.length === 1 ? lookup(chars[0].codePointAt(0) ?? 0) : undefined;
    if (whole !== undefined) return whole;
    if (KEYCAP_RE.test(composed)) {
      const digit = lookup(chars[0].codePointAt(0) ?? 0) ?? OTHER_EM;
      return digit + OTHER_EM * (chars.length - 1);
    }
    if (EMOJI_RE.test(composed)) return EMOJI_EM;
    let em = 0;
    for (const char of chars) {
      const code = char.codePointAt(0) ?? 0;
      em += lookup(code) ?? fallback(char, code);
    }
    return em;
  };
}

// ---------------------------------------------------------------------------
// Line breaking

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

const isUpper = (g: string | undefined) => g !== undefined && /^\p{Lu}/u.test(g);
const isLower = (g: string | undefined) => g !== undefined && /^\p{Ll}/u.test(g);
const isDigit = (g: string | undefined) => g !== undefined && /^\p{Nd}/u.test(g);
const isLetter = (g: string | undefined) => g !== undefined && /^\p{L}/u.test(g);
const isLoose = (g: string | undefined) => g !== undefined && (CJK_RE.test(g) || EMOJI_RE.test(g));

/**
 * A tag name split into words, at the places a person would break it: after `_` or `-`; before a capital that
 * follows a small letter or a digit ("Web3|Escrow"); before the last capital of a run of capitals that starts a
 * word ("XML|Parser"); between letters and a number of two or more digits ("summer|2024", "2024|summer"; "Web3"
 * stays whole); and around every Japanese, Chinese or Korean character and every emoji. Splits only between
 * grapheme clusters, so a letter and its marks stay together. Joining the words gives the name back.
 */
export function splitTagWords(name: string): string[] {
  const g = [...segmenter.segment(name)].map((s) => s.segment);
  const words: string[] = [];
  let word = "";
  for (let i = 0; i < g.length; i++) {
    const prev = g[i - 1];
    const cur = g[i];
    const next = g[i + 1];
    let digitRun = 0;
    while (isDigit(g[i + digitRun])) digitRun++;
    const breakBefore =
      i > 0 &&
      (prev === "_" ||
        prev === "-" ||
        isLoose(prev) ||
        isLoose(cur) ||
        (isUpper(cur) && (isLower(prev) || isDigit(prev))) ||
        (isUpper(cur) && isUpper(prev) && isLower(next)) ||
        (isDigit(cur) && isLetter(prev) && digitRun >= 2) ||
        (isLower(cur) && isDigit(prev) && isDigit(g[i - 2])));
    if (breakBefore && word) {
      words.push(word);
      word = "";
    }
    word += cur;
  }
  if (word) words.push(word);
  return words;
}

/** Where the tag goes: its box in px, and the sizes and line count allowed. */
export type TagBox = {
  width: number;
  height: number;
  /** Line height as a multiple of the font size. */
  lineHeight: number;
  maxLines: number;
  minFontSize: number;
  maxFontSize: number;
};

/** The tag as drawn: one font size, and the text of each line (`#` included on the first). */
export type TagLayout = { fontSize: number; lines: string[] };

const ELLIPSIS = "…";

/**
 * `#name` as large as fits the box, between the minimum and maximum size, on at most `maxLines` lines (fewer if
 * the box is too short for them at that size). Tried in order, the first that fits wins:
 *
 * 1. Breaks only between words (`splitTagWords`), at the largest size where every line fits.
 * 2. A word too long for a line at any allowed size (a name with no break points) is also broken between
 *    characters, at the largest size where the lines fit.
 * 3. At the minimum size the name is cut after the last line that fits, ending in "…".
 */
export function layoutTag(name: string, box: TagBox, advance: AdvanceEm): TagLayout {
  // A single cluster wider than a line even at the smallest size (e.g. one Indic conjunct of a hundred letters)
  // could never fit: it is drawn as "…". The "#" is its own cluster, so a name that starts with marks cannot
  // absorb it.
  const widestEm = box.width / box.minFontSize;
  const words: Word[] = splitTagWords(name).map((word, i) => {
    const graphemes = [...segmenter.segment(word)].map(({ segment }) => {
      const em = advance(segment);
      return em > widestEm ? { text: ELLIPSIS, em: advance(ELLIPSIS) } : { text: segment, em };
    });
    if (i === 0) graphemes.unshift({ text: "#", em: advance("#") });
    return { text: graphemes.map((g) => g.text).join(""), em: graphemes.reduce((sum, g) => sum + g.em, 0), graphemes };
  });
  if (words.length === 0) words.push({ text: "#", em: advance("#"), graphemes: [{ text: "#", em: advance("#") }] });
  const linesAllowed = (size: number) => Math.min(box.maxLines, Math.floor(box.height / (size * box.lineHeight)));

  for (const splitWords of [false, true]) {
    for (let size = box.maxFontSize; size >= box.minFontSize; size--) {
      const allowed = linesAllowed(size);
      if (allowed < 1) continue;
      const lines = packLines(words, box.width / size, splitWords);
      if (lines && lines.length <= allowed) return { fontSize: size, lines: lines.map(lineText) };
    }
  }

  const size = box.minFontSize;
  const lineEm = box.width / size;
  const allowed = Math.max(1, linesAllowed(size));
  const kept = (packLines(words, lineEm, true) ?? []).slice(0, allowed);
  // Only reached when the name needs more lines than allowed: cut the last one to make room for "…".
  const last = kept[allowed - 1] ?? { graphemes: [], em: 0 };
  const ellipsis = { text: ELLIPSIS, em: advance(ELLIPSIS) };
  while (last.graphemes.length > 0 && last.em + ellipsis.em > lineEm) last.em -= last.graphemes.pop()!.em;
  last.graphemes.push(ellipsis);
  kept[allowed - 1] = last;
  return { fontSize: size, lines: kept.map(lineText) };
}

type Grapheme = { text: string; em: number };
type Word = { text: string; em: number; graphemes: Grapheme[] };
type Line = { graphemes: Grapheme[]; em: number };

const lineText = (line: Line) => line.graphemes.map((g) => g.text).join("");

/**
 * Words into lines of at most `lineEm` em, first fit. Without `splitWords`, null when a word alone is too wide;
 * with it, such a word is broken between grapheme clusters.
 */
function packLines(words: Word[], lineEm: number, splitWords: boolean): Line[] | null {
  const lines: Line[] = [];
  let line: Line = { graphemes: [], em: 0 };
  const add = (graphemes: Grapheme[], em: number) => {
    line.graphemes.push(...graphemes);
    line.em += em;
  };
  const newLine = () => {
    if (line.graphemes.length > 0) lines.push(line);
    line = { graphemes: [], em: 0 };
  };
  for (const word of words) {
    if (line.em + word.em <= lineEm) {
      add(word.graphemes, word.em);
      continue;
    }
    newLine();
    if (word.em <= lineEm) {
      add(word.graphemes, word.em);
      continue;
    }
    if (!splitWords) return null;
    for (const g of word.graphemes) {
      if (line.graphemes.length > 0 && line.em + g.em > lineEm) newLine();
      add([g], g.em);
    }
  }
  newLine();
  return lines;
}
