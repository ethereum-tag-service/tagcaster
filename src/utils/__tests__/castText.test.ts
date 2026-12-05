import { describe, expect, it } from "vitest";
import {
  EXCERPT_MAX_CHARS,
  TITLE_MAX_BYTES,
  buildCastTitle,
  clipCastText,
  normalizeCastText,
  normalizeUsername,
  truncateText,
  utf8ByteLength,
} from "../castText.js";

const graphemes = (s: string) => Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s)).length;
/** True when the string has no unpaired surrogate, i.e. no code point was split. */
const wellFormed = (s: string) => new TextDecoder().decode(new TextEncoder().encode(s)) === s;

/** `n` words of the form "wNN", space-joined. */
const words = (n: number) => Array.from({ length: n }, (_, i) => `w${String(i).padStart(2, "0")}`).join(" ");

describe("normalizeCastText", () => {
  it("collapses line breaks, tabs and whitespace runs to single spaces and trims", () => {
    expect(normalizeCastText("  gm\n\nfrens\t\tand   all \r\n")).toBe("gm frens and all");
    expect(normalizeCastText("a b c d")).toBe("a b c d");
  });

  it("turns control characters into spaces and removes bidi controls", () => {
    expect(normalizeCastText("a\u0000b\u0007c\u007fd\u0085e")).toBe("a b c d e");
    expect(normalizeCastText("‮evil‬ ‏ok⁦!⁩")).toBe("evil ok!");
  });

  it("replaces a lone surrogate and keeps a valid pair", () => {
    expect(normalizeCastText("a\ud83db")).toBe("a�b");
    expect(normalizeCastText("b\udc00")).toBe("b�");
    expect(normalizeCastText("gm 🎉")).toBe("gm 🎉");
  });

  it("is empty for whitespace-only text", () => {
    expect(normalizeCastText(" \n\t ")).toBe("");
  });
});

describe("truncateText", () => {
  it("returns short ASCII text unchanged", () => {
    expect(truncateText("gm frens #ets", 100, 200)).toBe("gm frens #ets");
  });

  it("keeps text exactly at the character limit", () => {
    const text = "a".repeat(100);
    expect(truncateText(text, 100, 1000)).toBe(text);
  });

  it("keeps text exactly at the byte limit", () => {
    const text = "é".repeat(50); // 100 bytes
    expect(truncateText(text, 100, 100)).toBe(text);
  });

  it("moves a mid-word cut back to the last space and appends the ellipsis", () => {
    // "abcd " then 3-letter words: the 99th character falls inside word w23.
    const text = `abcd ${words(30)}`;
    const out = truncateText(text, 100, 1000);
    expect(out).toBe(`abcd ${words(23)}…`);
    expect(graphemes(out)).toBeLessThanOrEqual(100);
    expect(out.endsWith(" …")).toBe(false);
  });

  it("keeps the last word when the cut falls right after it", () => {
    // 25 words are 99 characters; the 100th is the space before w25.
    const out = truncateText(words(30), 100, 1000);
    expect(out).toBe(`${words(25)}…`);
    expect(graphemes(out)).toBe(100);
  });

  it("does not drop a word that ends exactly at the cut", () => {
    // 99 characters fit next to the ellipsis; the 100th character is a space.
    const text = `${"a".repeat(99)} tail`;
    expect(truncateText(text, 100, 1000)).toBe(`${"a".repeat(99)}…`);
  });

  it("cuts a very long word inside the word", () => {
    const out = truncateText("x".repeat(500), 100, 1000);
    expect(out).toBe(`${"x".repeat(99)}…`);
    expect(graphemes(out)).toBe(100);
  });

  it("cuts inside a long word when the last space is in the first half", () => {
    const out = truncateText(`gm ${"x".repeat(500)}`, 100, 1000);
    expect(out).toBe(`gm ${"x".repeat(96)}…`);
  });

  it("never splits a surrogate pair at the character cut", () => {
    const out = truncateText("🎉".repeat(150), 100, 10_000);
    expect(out).toBe(`${"🎉".repeat(99)}…`);
    expect(wellFormed(out)).toBe(true);
  });

  it("never splits a multibyte character at the byte cut", () => {
    // Budget 20 bytes: 3 for the ellipsis, 17 left; four 4-byte emoji fit, a fifth would not.
    const out = truncateText("🎉".repeat(10), 100, 20);
    expect(out).toBe("🎉🎉🎉🎉…");
    expect(utf8ByteLength(out)).toBe(19);
    expect(wellFormed(out)).toBe(true);
    // 2-byte characters against an odd budget.
    const accented = truncateText("é".repeat(50), 100, 24);
    expect(accented).toBe(`${"é".repeat(10)}…`);
    expect(utf8ByteLength(accented)).toBe(23);
  });

  it("keeps an emoji sequence whole (family, flag, skin tone)", () => {
    const family = "👨‍👩‍👧‍👦"; // 25 bytes, one character
    const out = truncateText(`${family}${family}${family}`, 100, 60);
    expect(out).toBe(`${family}${family}…`);
    expect(truncateText("🇯🇵🇯🇵🇯🇵", 2, 100)).toBe("🇯🇵…");
    expect(truncateText("👍🏽👍🏽👍🏽", 2, 100)).toBe("👍🏽…");
  });

  it("returns an empty string when not even one character fits", () => {
    expect(truncateText("🎉🎉", 100, 5)).toBe("");
    expect(truncateText("abc", 1, 100)).toBe("");
  });
});

describe("clipCastText", () => {
  it("is undefined without text", () => {
    expect(clipCastText(undefined)).toBeUndefined();
    expect(clipCastText("")).toBeUndefined();
    expect(clipCastText(" \n ")).toBeUndefined();
  });

  it("normalizes, and keeps short text whole", () => {
    expect(clipCastText("gm\nfrens  #ets")).toBe("gm frens #ets");
  });

  it("keeps 101 characters of a long cast and no NUL byte (Postgres text cannot hold one)", () => {
    const clipped = clipCastText(`a\u0000${"🎉".repeat(300)}`) as string;
    expect(graphemes(clipped)).toBe(EXCERPT_MAX_CHARS + 1);
    expect(clipped.includes("\u0000")).toBe(false);
    expect(wellFormed(clipped)).toBe(true);
  });

  it("keeps the was-cut marker when the character past the cap is a space", () => {
    // 49 x, space, 50 y: 100 characters. The 101st is a space and the cast goes on.
    const text = `${"x".repeat(49)} ${"y".repeat(50)} more words follow here`;
    const clipped = clipCastText(text) as string;
    expect(clipped).toBe(`${"x".repeat(49)} ${"y".repeat(50)} m`);
    expect(graphemes(clipped)).toBe(EXCERPT_MAX_CHARS + 2);
    expect(normalizeCastText(clipped)).toBe(clipped);
    expect(buildCastTitle("al", clipped)).toBe(buildCastTitle("al", text));
    expect(buildCastTitle("al", clipped).endsWith("…")).toBe(true);
  });

  it("gives the same title as the whole text with a space at character 99, 100, 101 or 102", () => {
    for (const spaceAt of [99, 100, 101, 102]) {
      // One space as character number `spaceAt`, then more text.
      const head = `${"x".repeat(spaceAt - 1)} `;
      for (const tail of ["more words follow here", "yy yy", "🎉 party", `${"z".repeat(300)}`]) {
        const text = `${head}${tail}`;
        const clipped = clipCastText(text) as string;
        expect(clipped.endsWith(" ")).toBe(false);
        expect(buildCastTitle("al", clipped)).toBe(buildCastTitle("al", text));
        expect(buildCastTitle("al", text).endsWith("…")).toBe(true);
      }
    }
  });

  it("gives the same title as the whole text for multibyte text with a space past the cap", () => {
    const texts = [
      `${"é".repeat(49)} ${"漢".repeat(50)} 続きがあります`,
      `${"🎉".repeat(100)} more`,
      `${"👨‍👩‍👧‍👦".repeat(100)} family`,
      `${"é".repeat(99)} é ${"é".repeat(40)}`,
      `${"漢".repeat(100)}\n\n次の行`,
    ];
    for (const text of texts) {
      const clipped = clipCastText(text) as string;
      expect(wellFormed(clipped)).toBe(true);
      expect(buildCastTitle("al", clipped)).toBe(buildCastTitle("al", text));
      expect(buildCastTitle("al", text).endsWith("…")).toBe(true);
    }
  });

  it("a cast of exactly 100 characters has no ellipsis, clipped or whole", () => {
    const text = `${"x".repeat(49)} ${"y".repeat(50)}`;
    expect(buildCastTitle("al", clipCastText(`${text} \n`))).toBe(`@al: ${text}`);
    expect(buildCastTitle("al", `${text} \n`)).toBe(`@al: ${text}`);
  });

  it("gives the same title as the whole text", () => {
    const texts = [
      words(40),
      "x".repeat(400),
      `${words(24)} ${"y".repeat(50)}`,
      "🎉".repeat(200),
      `${"a".repeat(99)} tail of the cast`,
      "a".repeat(100),
      "a".repeat(101),
    ];
    for (const text of texts) {
      expect(buildCastTitle("alice", clipCastText(text))).toBe(buildCastTitle("alice", text));
    }
  });
});

describe("normalizeUsername", () => {
  it("accepts fnames and ENS names", () => {
    expect(normalizeUsername("alice")).toBe("alice");
    expect(normalizeUsername("a")).toBe("a");
    expect(normalizeUsername("alice-2")).toBe("alice-2");
    expect(normalizeUsername("alice.eth")).toBe("alice.eth");
    expect(normalizeUsername("alice.base.eth")).toBe("alice.base.eth");
    expect(normalizeUsername("@alice")).toBe("alice");
    expect(normalizeUsername(" alice ")).toBe("alice");
  });

  it("rejects a missing, empty, placeholder or malformed username", () => {
    expect(normalizeUsername(undefined)).toBeUndefined();
    expect(normalizeUsername(null)).toBeUndefined();
    expect(normalizeUsername(42)).toBeUndefined();
    expect(normalizeUsername("")).toBeUndefined();
    expect(normalizeUsername("!1234")).toBeUndefined(); // Neynar placeholder for "no username"
    expect(normalizeUsername("Alice")).toBeUndefined();
    expect(normalizeUsername("ali ce")).toBeUndefined();
    expect(normalizeUsername("-alice")).toBeUndefined();
    expect(normalizeUsername("alice\n")).toBe("alice");
    expect(normalizeUsername("ali\nce")).toBeUndefined();
    expect(normalizeUsername("🐸.eth")).toBeUndefined();
    expect(normalizeUsername("a".repeat(64))).toBe("a".repeat(64));
    expect(normalizeUsername("a".repeat(65))).toBeUndefined();
  });
});

describe("buildCastTitle", () => {
  it("is '@username: <text>' for short ASCII text", () => {
    expect(buildCastTitle("alice", "gm frens #ets")).toBe("@alice: gm frens #ets");
  });

  it("falls back to 'Cast by @username' without text", () => {
    expect(buildCastTitle("alice")).toBe("Cast by @alice");
    expect(buildCastTitle("alice", null)).toBe("Cast by @alice");
    expect(buildCastTitle("alice", "")).toBe("Cast by @alice");
    expect(buildCastTitle("alice", " \n\t ")).toBe("Cast by @alice");
  });

  it("puts a multi-line cast on one line", () => {
    expect(buildCastTitle("alice", "line one\n\nline two\r\n  #ets")).toBe("@alice: line one line two #ets");
  });

  it("caps the excerpt at 100 characters, cut at a word boundary with an ellipsis", () => {
    const title = buildCastTitle("alice", `abcd ${words(40)}`);
    expect(title).toBe(`@alice: abcd ${words(23)}…`);
    expect(graphemes(title.slice("@alice: ".length))).toBeLessThanOrEqual(EXCERPT_MAX_CHARS);
  });

  it("keeps an excerpt of exactly 100 characters whole", () => {
    const text = "a".repeat(100);
    expect(buildCastTitle("alice", text)).toBe(`@alice: ${text}`);
    expect(buildCastTitle("alice", `${text}b`)).toBe(`@alice: ${"a".repeat(99)}…`);
  });

  it("counts UTF-8 bytes: an emoji-heavy excerpt is cut to fit 256 bytes", () => {
    // 100 emoji are 400 bytes: under the character cap, over the byte cap.
    const title = buildCastTitle("alice", "🎉".repeat(100));
    expect(utf8ByteLength(title)).toBeLessThanOrEqual(TITLE_MAX_BYTES);
    // "@alice: " is 8 bytes; 248 left; 3 for the ellipsis; 61 emoji = 244 bytes.
    expect(title).toBe(`@alice: ${"🎉".repeat(61)}…`);
    expect(utf8ByteLength(title)).toBe(8 + 244 + 3);
    expect(wellFormed(title)).toBe(true);
  });

  it("fills the title to exactly 256 bytes when the text allows it", () => {
    // "@alice: " (8 bytes) + 62 emoji (248 bytes) = 256 bytes, 62 characters: fits uncut.
    const title = buildCastTitle("alice", "🎉".repeat(62));
    expect(title).toBe(`@alice: ${"🎉".repeat(62)}`);
    expect(utf8ByteLength(title)).toBe(TITLE_MAX_BYTES);
  });

  it("stays within 256 bytes for the longest username and any text", () => {
    const username = "a".repeat(64);
    for (const text of ["🎉".repeat(300), "é".repeat(300), "x".repeat(300), words(60), "👨‍👩‍👧‍👦".repeat(40), "漢字".repeat(100)]) {
      const title = buildCastTitle(username, text);
      expect(utf8ByteLength(title)).toBeLessThanOrEqual(TITLE_MAX_BYTES);
      expect(wellFormed(title)).toBe(true);
      expect(title.startsWith(`@${username}: `)).toBe(true);
      expect(title.endsWith("…")).toBe(true);
    }
  });

  it("falls back when no character of the text fits", () => {
    // One character (a base letter with 200 combining marks, 401 bytes) is larger than the whole title.
    const zalgo = `a${"́".repeat(200)}`;
    expect(buildCastTitle("alice", zalgo)).toBe("Cast by @alice");
  });

  it("has no control or bidi characters whatever the cast holds", () => {
    const title = buildCastTitle("alice", "a\u0000b‮c d\te");
    expect(title).toBe("@alice: a bc d e");
  });
});
