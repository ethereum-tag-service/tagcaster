import { describe, expect, it } from "vitest";
import { extractHashtags, isValidHashtag, joinersAreBetweenNonAscii } from "../hashtagExtractor.js";

// ETSToken on ETS Base Sepolia v2 reverts DisallowedCharacterInTag on a joiner
// (U+200C, U+200D) that is not between two non-ASCII, non-joiner code points.
// A tag the contract rejects must not be extracted (tagcaster-qg3).
const ZWJ = "‍";
const ZWNJ = "‌";

describe("joiners in tags (ETS v2 tag-character rule)", () => {
  it.each([
    [`👨${ZWJ}👩`, true],
    [`👩${ZWJ}💻`, true],
    [`क्${ZWNJ}ष`, true],
    [`a${ZWJ}b`, false],
    [`${ZWJ}ab`, false],
    [`ab${ZWJ}`, false],
    [`👨${ZWJ}`, false],
    [`👨${ZWJ}${ZWJ}👩`, false],
    [`👨${ZWJ}a`, false],
    ["abc", true],
  ])("%j -> %s", (content, ok) => {
    expect(joinersAreBetweenNonAscii(content)).toBe(ok);
  });

  it("rejects tags with a misplaced joiner and keeps emoji ZWJ sequences", () => {
    expect(isValidHashtag(`#a${ZWJ}b`)).toBe(false);
    expect(isValidHashtag(`#${ZWJ}ab`)).toBe(false);
    expect(isValidHashtag(`#👨${ZWJ}`)).toBe(false);
    expect(isValidHashtag(`#👨${ZWJ}👩`)).toBe(true);
  });

  it("does not extract a tag the contract would reject", () => {
    const tags = extractHashtags(`gm #a${ZWJ}b #👨${ZWJ}👩 #ok`).map((t) => t.originalInput);
    expect(tags).toEqual([`#👨${ZWJ}👩`, "#ok"]);
  });

  it("drops a tag that ends in a joiner rather than stripping the joiner", () => {
    expect(extractHashtags(`gm #👨${ZWJ} #ok`).map((t) => t.originalInput)).toEqual(["#ok"]);
  });

  it("extracts the same tags the viewer links (web/lib/hashtags.ts)", () => {
    // Same text and result as web/lib/__tests__/hashtags.test.ts.
    const text = `#a${ZWJ}b #${ZWJ}ab #👨${ZWJ} #👨${ZWJ}${ZWJ}👩 #👨${ZWJ}a #👨${ZWJ}👩 #ok`;
    expect(extractHashtags(text).map((t) => t.originalInput)).toEqual([`#👨${ZWJ}👩`, "#ok"]);
  });
});
