import { describe, expect, it } from "vitest";
import { extractHashtags, isValidHashtag } from "../hashtagExtractor.js";

const inputs = (text: string) => extractHashtags(text).map((h) => h.originalInput);
const bytes = (s: string) => Buffer.byteLength(s, "utf8");

describe("tag length is measured in UTF-8 bytes (ETSToken checks bytes(tag).length)", () => {
  it("accepts an ASCII tag of exactly 32 bytes and rejects 33", () => {
    const ok = `#${"a".repeat(31)}`;
    const tooLong = `#${"a".repeat(32)}`;
    expect(isValidHashtag(ok)).toBe(true);
    expect(isValidHashtag(tooLong)).toBe(false);
  });

  it("rejects a CJK tag that is under 32 characters and over 32 bytes", () => {
    // The staging job that reverted with InvalidTagFormat: 18 UTF-16 units, 50 bytes.
    const tag = "#明日は冬のみかんと柚子も発売日🍊";
    expect(tag.length).toBeLessThanOrEqual(32);
    expect(bytes(tag)).toBe(50);
    expect(isValidHashtag(tag)).toBe(false);
    expect(inputs(`新商品 ${tag}`)).toEqual([]);
  });

  it("accepts a CJK tag at the 32-byte boundary and rejects one character more", () => {
    const ten = `#${"日".repeat(10)}`; // 1 + 30 = 31 bytes
    const eleven = `#${"日".repeat(11)}`; // 1 + 33 = 34 bytes
    expect(bytes(ten)).toBe(31);
    expect(isValidHashtag(ten)).toBe(true);
    expect(isValidHashtag(eleven)).toBe(false);
  });

  it("counts an emoji as its 4 bytes", () => {
    const seven = `#${"🍊".repeat(7)}`; // 1 + 28 = 29 bytes
    const eight = `#${"🍊".repeat(8)}`; // 1 + 32 = 33 bytes
    expect(isValidHashtag(seven)).toBe(true);
    expect(isValidHashtag(eight)).toBe(false);
  });

  it("keeps the valid tags of a cast and drops only the over-long one", () => {
    expect(inputs("#みかん #明日は冬のみかんと柚子も発売日🍊 #yuzu")).toEqual(["#みかん", "#yuzu"]);
  });
});
