import { describe, expect, it } from "vitest";
import {
  findHashtags,
  HASHTAG_PROBLEM_MESSAGES,
  hashtagProblem,
  isValidHashtag,
  normalizeMachineName,
  segmentCastText,
  type Segment,
} from "@/lib/hashtags";

const join = (segments: Segment[]) => segments.map((s) => s.text).join("");
const tag = (text: string, machineName: string): Segment => ({ kind: "hashtag", text, machineName });
const plain = (text: string): Segment => ({ kind: "text", text });
const url = (href: string): Segment => ({ kind: "url", text: href, href });
const mention = (username: string, text = `@${username}`): Segment => ({ kind: "mention", text, username });

describe("findHashtags (processor extraction rules)", () => {
  it("finds hashtags at the start, middle and end", () => {
    expect(findHashtags("#start mid #middle end #end").map((h) => h.machineName)).toEqual([
      "start",
      "middle",
      "end",
    ]);
  });

  it("requires start of text or whitespace before #", () => {
    expect(findHashtags("Campaign#Defi")).toEqual([]);
    expect(findHashtags("a\n#line\t#tab")).toMatchObject([{ text: "#line" }, { text: "#tab" }]);
    expect(findHashtags("(#paren")).toEqual([]);
  });

  it("strips trailing punctuation and reports the cleaned span", () => {
    const text = "#WhatChannelShouldICastThisIn? #Hashtags!";
    const found = findHashtags(text);
    expect(found).toEqual([
      { start: 0, end: 29, text: "#WhatChannelShouldICastThisIn", machineName: "whatchannelshouldicastthisin" },
      { start: 31, end: 40, text: "#Hashtags", machineName: "hashtags" },
    ]);
    expect(text.slice(found[0].start, found[0].end)).toBe("#WhatChannelShouldICastThisIn");
  });

  it("truncates at @, / and \\", () => {
    expect(findHashtags("#support@company.com #a/b #back\\slash").map((h) => h.text)).toEqual([
      "#support",
      "#a",
      "#back",
    ]);
  });

  it("rejects internal punctuation, numeric-only and out-of-range lengths", () => {
    expect(findHashtags("#foo.bar #foo+bar #123 #1_2-3 # #")).toEqual([]);
    expect(findHashtags(`#${"a".repeat(31)}`)).toHaveLength(1);
    expect(findHashtags(`#${"a".repeat(32)}`)).toEqual([]);
  });

  it("keeps hyphen, underscore, digits mixed with letters", () => {
    expect(findHashtags("#web3 #johnny_soltani_art #e-acc").map((h) => h.machineName)).toEqual([
      "web3",
      "johnny_soltani_art",
      "e-acc",
    ]);
  });

  it("handles Unicode letters and emoji", () => {
    expect(findHashtags("#中文 #Über #☕️ #🇨🇭swiss").map((h) => h.machineName)).toEqual([
      "中文",
      "über",
      "☕️",
      "🇨🇭swiss",
    ]);
  });

  it("stops a candidate at a second #", () => {
    expect(findHashtags("#one#two").map((h) => h.text)).toEqual(["#one"]);
  });

  it("measures the 32 limit in UTF-8 bytes, like the processor and ETS", () => {
    const ascii32 = `#${"a".repeat(31)}`;
    const cjk31 = `#${"日".repeat(10)}`;
    const cjk34 = `#${"日".repeat(11)}`;
    const text = `${ascii32} #${"a".repeat(32)} ${cjk31} ${cjk34} #明日は冬のみかんと柚子も発売日🍊`;
    expect(findHashtags(text).map((h) => h.text)).toEqual([ascii32, cjk31]);
  });

  it("links a joiner only between two non-ASCII characters, like the processor and ETS v2", () => {
    const ZWJ = "‍";
    // Same text and result as src/utils/__tests__/hashtagExtractor.joiners.test.ts.
    const text = `#a${ZWJ}b #${ZWJ}ab #👨${ZWJ} #👨${ZWJ}${ZWJ}👩 #👨${ZWJ}a #👨${ZWJ}👩 #ok`;
    expect(findHashtags(text).map((h) => h.text)).toEqual([`#👨${ZWJ}👩`, "#ok"]);
  });
});

describe("normalizeMachineName", () => {
  it("drops a leading # and lowercases", () => {
    expect(normalizeMachineName("#Farcaster")).toBe("farcaster");
    expect(normalizeMachineName("farcaster")).toBe("farcaster");
  });
});

describe("segmentCastText", () => {
  it("returns one plain segment for text without links", () => {
    expect(segmentCastText("just words", [])).toEqual([plain("just words")]);
    expect(segmentCastText("", [])).toEqual([]);
  });

  it("links leading, mid and trailing onchain hashtags", () => {
    const segments = segmentCastText("#lead in #mid and #trail", ["lead", "mid", "trail"]);
    expect(segments).toEqual([
      tag("#lead", "lead"),
      plain(" in "),
      tag("#mid", "mid"),
      plain(" and "),
      tag("#trail", "trail"),
    ]);
  });

  it("links only the cleaned part of a hashtag followed by punctuation", () => {
    expect(segmentCastText("#WhatChannelShouldICastThisIn? #Hashtags!", ["whatchannelshouldicastthisin", "hashtags"])).toEqual([
      tag("#WhatChannelShouldICastThisIn", "whatchannelshouldicastthisin"),
      plain("? "),
      tag("#Hashtags", "hashtags"),
      plain("!"),
    ]);
  });

  it("matches case-insensitively and links with the onchain machine name", () => {
    expect(segmentCastText("#FarCaster #FARCASTER", ["Farcaster"])).toEqual([
      tag("#FarCaster", "Farcaster"),
      plain(" "),
      tag("#FARCASTER", "Farcaster"),
    ]);
    expect(segmentCastText("#farcaster", ["#FARCASTER"])).toEqual([tag("#farcaster", "#FARCASTER")]);
  });

  it("does not link Campaign#Defi even when defi is onchain", () => {
    expect(segmentCastText("Campaign#Defi #defi", ["defi"])).toEqual([plain("Campaign#Defi "), tag("#defi", "defi")]);
  });

  it("leaves hashtags that were not written onchain as plain text", () => {
    expect(segmentCastText("#SocialFi #clawcaster #Farcaster", ["farcaster", "clawcaster"])).toEqual([
      plain("#SocialFi "),
      tag("#clawcaster", "clawcaster"),
      plain(" "),
      tag("#Farcaster", "farcaster"),
    ]);
  });

  it("links every occurrence of a duplicated hashtag", () => {
    const segments = segmentCastText("#organic one #organic two #Organic", ["organic", "organic"]);
    expect(segments.filter((s) => s.kind === "hashtag")).toHaveLength(3);
  });

  it("links Unicode and emoji hashtags", () => {
    expect(segmentCastText("Hi #中文 #Über #☕️!", ["中文", "über", "☕️"])).toEqual([
      plain("Hi "),
      tag("#中文", "中文"),
      plain(" "),
      tag("#Über", "über"),
      plain(" "),
      tag("#☕️", "☕️"),
      plain("!"),
    ]);
  });

  it("links 5 onchain hashtags out of 30 and keeps the text intact", () => {
    const names = Array.from({ length: 30 }, (_, i) => `tag${i}`);
    const text = names.map((n) => `#${n}`).join(" ");
    const onchain = ["tag0", "tag7", "tag14", "tag21", "tag29"];
    const segments = segmentCastText(text, onchain);
    expect(segments.filter((s) => s.kind === "hashtag").map((s) => (s as { machineName: string }).machineName)).toEqual(onchain);
    expect(join(segments)).toBe(text);
    expect(segments[0]).toEqual(tag("#tag0", "tag0"));
    expect(segments[segments.length - 1]).toEqual(tag("#tag29", "tag29"));
  });

  it("links URLs and strips trailing punctuation", () => {
    expect(segmentCastText("See https://example.com/a?b=1. Or (https://example.com/x).", [])).toEqual([
      plain("See "),
      url("https://example.com/a?b=1"),
      plain(". Or ("),
      url("https://example.com/x"),
      plain(")."),
    ]);
  });

  it("keeps a closing paren that belongs to the URL", () => {
    expect(segmentCastText("https://en.wikipedia.org/wiki/Foo_(bar), ok", [])).toEqual([
      url("https://en.wikipedia.org/wiki/Foo_(bar)"),
      plain(", ok"),
    ]);
  });

  it("keeps trailing _, * and ~ that are part of the URL", () => {
    expect(segmentCastText("https://en.wikipedia.org/wiki/Foo_ next", [])).toEqual([
      url("https://en.wikipedia.org/wiki/Foo_"),
      plain(" next"),
    ]);
    expect(segmentCastText("https://x.example/~user https://x.example/a*", [])).toEqual([
      url("https://x.example/~user"),
      plain(" "),
      url("https://x.example/a*"),
    ]);
  });

  it("does not treat a URL fragment as a hashtag", () => {
    expect(segmentCastText("https://example.com/#tag", ["tag"])).toEqual([url("https://example.com/#tag")]);
  });

  it("does not link non-http schemes or a bare scheme", () => {
    expect(segmentCastText("javascript:alert(1) ftp://x.org https://", [])).toEqual([
      plain("javascript:alert(1) ftp://x.org https://"),
    ]);
  });

  it("finds mentions at the start or after whitespace", () => {
    expect(segmentCastText("@borodutch  Can you, @dwr.eth? email a@b.com", [])).toEqual([
      mention("borodutch"),
      plain("  Can you, "),
      mention("dwr.eth"),
      plain("? email a@b.com"),
    ]);
  });

  it("lowercases the mention username and stops at punctuation", () => {
    expect(segmentCastText("@Alice's post", [])).toEqual([mention("alice", "@Alice"), plain("'s post")]);
  });

  it("mixes hashtags, URLs and mentions", () => {
    const text = "@vitalik read https://ets.xyz #ETS #notonchain\n\n#web3";
    const segments = segmentCastText(text, ["ets", "web3"]);
    expect(segments).toEqual([
      mention("vitalik"),
      plain(" read "),
      url("https://ets.xyz"),
      plain(" "),
      tag("#ETS", "ets"),
      plain(" #notonchain\n\n"),
      tag("#web3", "web3"),
    ]);
    expect(join(segments)).toBe(text);
  });

  it("never loses or reorders text", () => {
    const samples = [
      "#a#b c #d. https://x.y/z) @e-",
      "Join & Earn $USDC -  10K USDC airdrop Campaign#SocialFi #clawcaster #Farcaster",
      "🇨🇭\n(In all 4 official Swiss Languages ofc) 🫡 #SvizraGonnaSvizra 🇨🇭",
    ];
    for (const text of samples) {
      expect(join(segmentCastText(text, ["a", "d", "clawcaster", "farcaster", "svizragonnasvizra"]))).toBe(text);
    }
  });
});

describe("hashtagProblem / isValidHashtag (the strict check)", () => {
  it("accepts hashtags the processor writes", () => {
    for (const ok of ["#base", "#Base", "#a", "#web3", "#Âmnhạc", "#日本", "#🔥", "#a_b-c", "#a1"]) {
      expect(hashtagProblem(ok), ok).toBeNull();
      expect(isValidHashtag(ok)).toBe(true);
    }
  });

  it("counts the # in the 32-byte limit", () => {
    expect(hashtagProblem(`#${"a".repeat(31)}`)).toBeNull();
    expect(hashtagProblem(`#${"a".repeat(32)}`)).toBe("too_long");
    // 10 three-byte characters + # = 31 bytes; 11 = 34.
    expect(hashtagProblem(`#${"日".repeat(10)}`)).toBeNull();
    expect(hashtagProblem(`#${"日".repeat(11)}`)).toBe("too_long");
  });

  it("names the rule a string breaks, and strips nothing", () => {
    expect(hashtagProblem("base")).toBe("missing_hash");
    expect(hashtagProblem("#")).toBe("empty");
    expect(hashtagProblem("#a#b")).toBe("extra_hash");
    expect(hashtagProblem("##base")).toBe("extra_hash");
    expect(hashtagProblem("#base!")).toBe("characters");
    expect(hashtagProblem("#ba se")).toBe("characters");
    expect(hashtagProblem("#base/x")).toBe("characters");
    expect(hashtagProblem("#a\u200db")).toBe("joiner");
    expect(hashtagProblem("#123")).toBe("no_letter");
    expect(hashtagProblem("#_-1")).toBe("no_letter");
    expect(isValidHashtag("#base!")).toBe(false);
  });

  it("has a message for every problem", () => {
    for (const message of Object.values(HASHTAG_PROBLEM_MESSAGES)) expect(message).toMatch(/\.$/);
    expect(HASHTAG_PROBLEM_MESSAGES.too_long).toBe("A tag can be at most 32 bytes, including the #.");
  });

  it("agrees with findHashtags on every tag it finds", () => {
    const text = "#ok #Âmnhạc #🔥 #123 #a‍b #fine! #a#b";
    for (const found of findHashtags(text)) expect(isValidHashtag(found.text), found.text).toBe(true);
  });
});
