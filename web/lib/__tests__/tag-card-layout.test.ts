import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { displayAdvance, ogFonts, tagCardBox, type TagCardKind } from "@/lib/og-card";
import {
  TAGLINES,
  castCountLabel,
  hasStrongRtl,
  layoutTag,
  readAdvances,
  roundedCastCount,
  splitTagWords,
  stableHash,
  taglineFor,
  type AdvanceEm,
  type TagBox,
} from "@/lib/tag-card-layout";

const font = (file: string) => readAdvances(readFileSync(join(process.cwd(), "assets/fonts", file)));

describe("cast count chip", () => {
  it("rounds down to 10s under 100, 50s under 1,000, then 100s, and hides under 10", () => {
    const cases: [number, string | null][] = [
      [0, null],
      [9, null],
      [10, "10+ casts"],
      [19, "10+ casts"],
      [99, "90+ casts"],
      [100, "100+ casts"],
      [149, "100+ casts"],
      [150, "150+ casts"],
      [999, "950+ casts"],
      [1000, "1,000+ casts"],
      [1099, "1,000+ casts"],
      [1100, "1,100+ casts"],
      [123_456, "123,400+ casts"],
    ];
    for (const [count, label] of cases) expect([count, castCountLabel(count)]).toEqual([count, label]);
  });

  it("shows no chip without a count or for a count that is not a whole number", () => {
    expect(castCountLabel(null)).toBeNull();
    for (const bad of [-5, 12.5, Number.NaN, Number.POSITIVE_INFINITY]) expect(roundedCastCount(bad)).toBeNull();
  });
});

describe("taglineFor", () => {
  const E = TAGLINES[4];

  it("has the six owner-approved lines, F as reworded", () => {
    expect(TAGLINES).toHaveLength(6);
    expect(E).toBe("Your people are in here.");
    expect(TAGLINES[5]).toBe("Go on. Follow this hashtag.");
  });

  it("gives a tag the same line every time, from its machine name", () => {
    // Pinned: a change to the hash or the list would move every tag's line.
    expect(stableHash("gm")).toBe(1142979185);
    expect(taglineFor("gm", true)).toBe("Go on. Follow this hashtag.");
    expect(taglineFor("farcaster", true)).toBe("Don't just tag it. Follow it.");
    expect(taglineFor("tagcasterdev", false)).toBe("Follow it, and its casts come to you.");
    for (const name of ["gm", "farcaster", "càphêsữaĐá", "餃子の気分"]) {
      expect(taglineFor(name, true)).toBe(taglineFor(name, true));
      expect(taglineFor(name, false)).toBe(taglineFor(name, false));
    }
  });

  it("uses E only with the chip; a tag that hashes to E gets another stable line without it", () => {
    // "bizarrebeasts" hashes to E.
    expect(stableHash("bizarrebeasts") % 6).toBe(4);
    expect(taglineFor("bizarrebeasts", true)).toBe(E);
    expect(taglineFor("bizarrebeasts", false)).toBe("You follow people. Now follow this.");
    let hashedToE = 0;
    const seen = new Set<string>();
    for (let i = 0; i < 600; i++) {
      const name = `tag${i}`;
      const withChip = taglineFor(name, true);
      const without = taglineFor(name, false);
      seen.add(withChip);
      expect(without).not.toBe(E);
      if (withChip === E) hashedToE++;
      // Only a tag that hashes to E changes line when its chip comes or goes.
      else expect(without).toBe(withChip);
    }
    expect(seen.size).toBe(6);
    expect(hashedToE).toBeGreaterThan(50);
  });
});

describe("readAdvances", () => {
  it("reads the glyph widths from the font files", () => {
    const latin = font("SpaceGrotesk-Bold-latin.ttf");
    expect(latin.get("#".codePointAt(0)!)).toBe(0.636);
    expect(latin.get("a".codePointAt(0)!)).toBe(0.578);
    expect(latin.get("M".codePointAt(0)!)).toBe(0.882);
    expect(latin.get("ń".codePointAt(0)!)).toBeUndefined();
    expect(font("SpaceGrotesk-Bold-latin-ext.ttf").get("ń".codePointAt(0)!)).toBe(0.616);
    expect(font("SpaceGrotesk-Bold-vietnamese.ttf").get("ạ".codePointAt(0)!)).toBe(0.578);
  });
});

describe("fonts", () => {
  it("registers each Space Grotesk subset under its own family name", async () => {
    // next/og uses one file per family and weight: a second file under the same name would be ignored.
    const fonts = await ogFonts();
    const keys = fonts.map((f) => `${f.name}/${f.weight}`);
    expect(new Set(keys).size).toBe(keys.length - 1); // Inter's two subsets still share a name (see README).
    expect(fonts.filter((f) => f.name.startsWith("Space Grotesk")).map((f) => f.name)).toEqual([
      "Space Grotesk",
      "Space Grotesk Latin Ext",
      "Space Grotesk Vietnamese",
    ]);
  });

  it("measures letters from every subset, a letter with combining marks as its base", async () => {
    const advance = await displayAdvance();
    expect(advance("a")).toBe(0.578);
    expect(advance("ń")).toBe(0.616);
    expect(advance("ạ")).toBe(0.578);
    expect(advance("ữ".normalize("NFD"))).toBe(advance("ữ"));
    expect(advance("気")).toBe(1);
  });

  it("measures what the fonts lack so it cannot be drawn wider than measured", async () => {
    const advance = await displayAdvance();
    expect(advance("🎉")).toBe(1.2);
    expect(advance("🇻🇳")).toBe(1.2);
    // A keycap after other characters is drawn as its digit and two missing-glyph boxes, wider than its emoji.
    expect(advance("1\uFE0F\u20E3")).toBeCloseTo(advance("1") + 2 * 1.02, 6);
    // A spacing mark takes room; only nonspacing and enclosing marks take none.
    expect(advance("\u0903")).toBe(1.02);
    expect(advance("\u0903".repeat(199))).toBeCloseTo(199 * 1.02, 6);
    expect(advance("a\u0903")).toBeCloseTo(0.578 + 1.02, 6);
    expect(advance("a\u20DD")).toBe(0.578);
    // An Arabic ligature word is one character several em wide.
    expect(advance("\uFDFD")).toBeGreaterThanOrEqual(4);
    // A Devanagari conjunct of a hundred letters is one cluster.
    expect(advance("क" + "्क".repeat(99))).toBeGreaterThan(100);
  });
});

describe("hasStrongRtl", () => {
  it("finds a strong right-to-left character in any script, in or outside the BMP", () => {
    for (const name of [
      "שלום", // Hebrew
      "مرحبا", // Arabic
      "ܫܠܡܐ", // Syriac
      "ދިވެހި", // Thaana
      "ߒߞߏ", // N'Ko
      "gm_שלום", // Latin with Hebrew
      "Shalom\uFB2A", // Hebrew presentation form
      "\uFEFB", // Arabic presentation form (lam-alef)
      "\uFDFD", // Arabic ligature (bismillah), a symbol
      "\u{10900}", // Phoenician
      "\u{10D00}", // Hanifi Rohingya
      "\u{1E900}\u{1E923}", // Adlam
      "\u{1EE00}", // Arabic mathematical alef
      "gm\u200F", // RLM
      "gm\u061C", // ALM
    ]) {
      expect(hasStrongRtl(name), name).toBe(true);
    }
  });

  it("ignores names without one: Latin, Vietnamese, Japanese, emoji, Arabic digits and marks alone", () => {
    for (const name of [
      "BizarreBeasts",
      "CàPhêSữaĐá",
      "Wrocław_Poznań",
      "餃子の気分",
      "🎉party",
      "1\uFE0F\u20E3go",
      "gm\u0663\u06F5", // Arabic-Indic and Persian digits
      "a\u05B0", // a Hebrew point on a Latin letter
      "gm\u0600", // Arabic number sign (format)
      "",
    ]) {
      expect(hasStrongRtl(name), name).toBe(false);
    }
  });
});

describe("splitTagWords", () => {
  it("breaks camel case, digits, underscores and hyphens between words", () => {
    expect(splitTagWords("UniversalWeb3EscrowProtocol")).toEqual(["Universal", "Web3", "Escrow", "Protocol"]);
    expect(splitTagWords("BizarreBeasts")).toEqual(["Bizarre", "Beasts"]);
    expect(splitTagWords("XMLParser")).toEqual(["XML", "Parser"]);
    expect(splitTagWords("summer2024")).toEqual(["summer", "2024"]);
    expect(splitTagWords("2024summer")).toEqual(["2024", "summer"]);
    expect(splitTagWords("Base2024Summer")).toEqual(["Base", "2024", "Summer"]);
    expect(splitTagWords("wroclaw_poznan")).toEqual(["wroclaw_", "poznan"]);
    expect(splitTagWords("tag-caster")).toEqual(["tag-", "caster"]);
    expect(splitTagWords("gm")).toEqual(["gm"]);
  });

  it("breaks Vietnamese at capitals and never splits a letter from its marks", () => {
    expect(splitTagWords("CàPhêSữaĐá")).toEqual(["Cà", "Phê", "Sữa", "Đá"]);
    const decomposed = "CàPhêSữaĐá".normalize("NFD");
    expect(splitTagWords(decomposed).map((w) => w.normalize("NFC"))).toEqual(["Cà", "Phê", "Sữa", "Đá"]);
  });

  it("breaks between Chinese and Japanese characters", () => {
    expect(splitTagWords("華岡金融")).toEqual(["華", "岡", "金", "融"]);
    expect(splitTagWords("餃子の気分")).toEqual(["餃", "子", "の", "気", "分"]);
    expect(splitTagWords("web3日本")).toEqual(["web3", "日", "本"]);
  });

  it("gives the name back when joined", () => {
    for (const name of ["UniversalWeb3EscrowProtocolXYZab", "a_b-c2024dEF", "CàPhêSữaĐá", "華岡金融法研討會"]) {
      expect(splitTagWords(name).join("")).toBe(name);
    }
  });
});

describe("layoutTag", () => {
  let advance: AdvanceEm;
  const widthPx = (text: string, size: number) => {
    let em = 0;
    for (const { segment } of new Intl.Segmenter("en", { granularity: "grapheme" }).segment(text)) em += advance(segment);
    return em * size;
  };
  /** Every line fits the box's width, the lines fit its height, at most 3 lines. */
  const expectFits = (name: string, box: TagBox) => {
    const { fontSize, lines } = layoutTag(name, box, advance);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.length).toBeLessThanOrEqual(3);
    expect(fontSize).toBeGreaterThanOrEqual(box.minFontSize);
    expect(fontSize).toBeLessThanOrEqual(box.maxFontSize);
    expect(lines.length * fontSize * box.lineHeight).toBeLessThanOrEqual(box.height);
    for (const line of lines) expect(widthPx(line, fontSize)).toBeLessThanOrEqual(box.width + 1e-6);
    return { fontSize, lines };
  };
  const boxes = (["miniapp", "link"] as TagCardKind[]).flatMap((kind) => [tagCardBox(kind, true), tagCardBox(kind, false)]);

  it("loads the display font's widths", async () => {
    advance = await displayAdvance();
  });

  it("draws a short tag at the largest size on one line", () => {
    expect(layoutTag("GM", tagCardBox("miniapp", true), advance)).toEqual({ fontSize: 340, lines: ["#GM"] });
    const link = layoutTag("GM", tagCardBox("link", true), advance);
    expect(link.lines).toEqual(["#GM"]);
    // The link preview is shorter: its height decides the size.
    expect(link.fontSize).toBeLessThan(200);
  });

  it("breaks camel case between words, up to 3 lines (a 32-byte tag)", () => {
    const name = "UniversalWeb3EscrowProtocolXYZab";
    expect(new TextEncoder().encode(`#${name}`).length).toBe(33);
    for (const box of boxes) {
      const { lines } = expectFits(name, box);
      expect(lines.join("")).toBe(`#${name}`);
      // Every break is between words.
      const starts = new Set<number>();
      let at = 1;
      for (const word of splitTagWords(name)) {
        starts.add(at);
        at += word.length;
      }
      let offset = 0;
      for (const line of lines.slice(0, -1)) {
        offset += line.length;
        expect(starts.has(offset)).toBe(true);
      }
    }
    expect(layoutTag(name, tagCardBox("miniapp", true), advance).lines).toEqual([
      "#UniversalWeb3",
      "EscrowProtocol",
      "XYZab",
    ]);
  });

  it("breaks after digits and underscores", () => {
    const box = tagCardBox("link", true);
    expect(layoutTag("Base2024SummerHackathonWinners", box, advance).lines.join("|")).toMatch(/^#Base2024Summer\|/);
    expect(layoutTag("wroclaw_poznan_gdansk_krakow", box, advance).lines[0]).toMatch(/_$/);
  });

  it("breaks a long name with no break points between letters, larger than the smallest size", () => {
    const name = "thequickbrownfoxjumpsoverthelazydogandthenkeepsonrunningforever";
    for (const box of boxes) {
      const { fontSize, lines } = expectFits(name, box);
      expect(lines.join("")).toBe(`#${name}`);
      expect(lines.length).toBeGreaterThan(1);
      expect(fontSize).toBeGreaterThan(box.minFontSize);
    }
  });

  it("cuts a 200-character run cleanly after 3 lines, ending in …", () => {
    const name = "a".repeat(200);
    for (const box of boxes) {
      const { fontSize, lines } = expectFits(name, box);
      expect(fontSize).toBe(box.minFontSize);
      expect(lines).toHaveLength(3);
      expect(lines[2].endsWith("…")).toBe(true);
      expect(`#${name}`.startsWith(lines.join("").slice(0, -1))).toBe(true);
    }
  });

  it("fits Vietnamese, breaking at capitals", () => {
    for (const box of boxes) {
      const { lines } = expectFits("CàPhêSữaĐáSàiGònBuổiSáng", box);
      for (const line of lines.slice(1)) expect(line).toMatch(/^\p{Lu}/u);
    }
  });

  it("fits Chinese and Japanese, breaking between characters", () => {
    for (const box of boxes) {
      for (const name of ["華岡金融法研討會", "餃子の気分", "中華民國台灣華岡金融法研討會餃子の気分台北市"]) {
        expect(expectFits(name, box).lines.join("")).toBe(`#${name}`);
      }
    }
    // Each character is a break point, so a long name wraps at a larger size instead of shrinking to one line.
    const { fontSize, lines } = layoutTag("中華民國台灣華岡金融法研討會", tagCardBox("miniapp", false), advance);
    expect(lines.length).toBeGreaterThan(1);
    expect(fontSize).toBeGreaterThan(100);
  });

  it("fits every name in every box", () => {
    for (const box of boxes) {
      for (let length = 1; length <= 200; length++) expectFits("M".repeat(length), box);
      for (const name of ["W".repeat(32), "l".repeat(200), "ReceiveFacebookPayments", "_".repeat(31), "🎉🎉🎉party"]) {
        expectFits(name, box);
      }
    }
  });

  it("never grows a name of words as it gets longer", () => {
    for (const box of boxes) {
      let previous = Number.POSITIVE_INFINITY;
      for (let words = 1; words <= 100; words++) {
        const { fontSize } = expectFits("Mm".repeat(words), box);
        expect(fontSize).toBeLessThanOrEqual(previous);
        previous = fontSize;
      }
    }
  });

  it("keeps a word whole on one line while it fits at the smallest size", () => {
    // One line at a smaller size reads better than the same word split at an arbitrary letter.
    const { fontSize, lines } = layoutTag("bitcoinmaximalistsclub", tagCardBox("link", true), advance);
    expect(lines).toEqual(["#bitcoinmaximalistsclub"]);
    expect(fontSize).toBeGreaterThanOrEqual(56);
  });

  it("draws a cluster too wide for a line at the smallest size as an ellipsis", () => {
    for (const box of boxes) {
      const conjunct = "क" + "्क".repeat(99);
      expect(layoutTag(conjunct, box, advance).lines).toEqual(["#…"]);
      expect(layoutTag(`go${conjunct}`, box, advance).lines.join("")).toBe("#go…");
      expect(layoutTag("\u0903".repeat(199), box, advance).lines).toEqual(["#…"]);
      // A cluster that fits at the smallest size is kept.
      expect(layoutTag("\uFDFD".repeat(5), box, advance).lines.join("")).toBe(`#${"\uFDFD".repeat(5)}`);
    }
  });

  it("fits keycaps, spacing marks and ligature words by their measure", () => {
    for (const box of boxes) {
      expectFits("1\uFE0F\u20E32\uFE0F\u20E33\uFE0F\u20E3go", box);
      expectFits("\uFDFD".repeat(12), box);
      expectFits(`ab${"\u0915\u0903".repeat(60)}`, box);
    }
  });
});
