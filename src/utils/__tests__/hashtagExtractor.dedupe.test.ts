import { describe, expect, it } from "vitest";
import { dedupeTagStrings, extractHashtags, tagIdentityKey } from "../hashtagExtractor.js";

const inputs = (text: string) => extractHashtags(text).map((h) => h.originalInput);

describe("repeated hashtags (ETS rejects an input that repeats a tag)", () => {
  it("returns an exact repeat once", () => {
    expect(inputs("#news #markets\n\n#crypto #news")).toEqual(["#news", "#markets", "#crypto"]);
  });

  it("returns a repeat in another ASCII case once, keeping the first spelling", () => {
    expect(inputs("earn #Clawcaster #clawcaster #Farcaster")).toEqual(["#Clawcaster", "#Farcaster"]);
  });

  it("returns a repeated non-ASCII tag once", () => {
    expect(inputs("#أخبار_عاجلة #الأسواق\n\n#العملات_الرقمية #أخبار_عاجلة")).toEqual([
      "#أخبار_عاجلة",
      "#الأسواق",
      "#العملات_الرقمية",
    ]);
  });

  it("keeps the position of the first occurrence", () => {
    const [only] = extractHashtags("#base and again #BASE");
    expect(only.position).toBe(0);
    expect(extractHashtags("#base and again #BASE")).toHaveLength(1);
  });

  it("keeps tags that differ only in non-ASCII case: ETS lowercases A-Z only", () => {
    expect(tagIdentityKey("#École")).not.toBe(tagIdentityKey("#école"));
    expect(inputs("#École #école")).toEqual(["#École", "#école"]);
  });

  it("tagIdentityKey lowercases ASCII letters and nothing else", () => {
    expect(tagIdentityKey("#BiTCOin")).toBe("#bitcoin");
    expect(tagIdentityKey("#ÉCOLE")).toBe("#École");
  });

  it("dedupeTagStrings keeps order and first spelling", () => {
    expect(dedupeTagStrings(["#A", "#b", "#a", "#B", "#c"])).toEqual(["#A", "#b", "#c"]);
    expect(dedupeTagStrings([])).toEqual([]);
  });
});
