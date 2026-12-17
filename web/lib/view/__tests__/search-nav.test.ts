import { describe, expect, it } from "vitest";
import { hashtag } from "@/lib/view/format";
import { activeNav, tagFromPathname } from "@/lib/view/nav";
import { cursorParam, decodeSegment, olderHref } from "@/lib/view/params";
import { normalizeSearchQuery, searchRedirectPath } from "@/lib/view/search";

describe("search", () => {
  it.each([
    ["farcaster", "farcaster"],
    ["  #Farcaster  ", "Farcaster"],
    ["# farcaster", "farcaster"],
    ["##x", "#x"],
    ["Âmnhạc", "Âmnhạc"],
  ])("normalizes %j to %j, keeping case", (raw, name) => {
    expect(normalizeSearchQuery(raw)).toBe(name);
  });

  it.each([null, undefined, "", "   ", "#", " # "])("treats %j as empty", (raw) => {
    expect(normalizeSearchQuery(raw)).toBeNull();
    expect(searchRedirectPath(raw)).toBe("/");
  });

  it("redirects to the encoded tag path", () => {
    expect(searchRedirectPath("#farcaster")).toBe("/tag/farcaster");
    expect(searchRedirectPath("Âmnhạc")).toBe("/tag/%C3%82mnh%E1%BA%A1c");
    expect(searchRedirectPath("a/b?c=d")).toBe("/tag/a%2Fb%3Fc%3Dd");
    expect(searchRedirectPath("two words")).toBe("/tag/two%20words");
  });
});

describe("nav", () => {
  it.each([
    ["/", "feed"],
    ["/tag/farcaster", "tags"],
    ["/tags", "tags"],
    ["/about", "about"],
    ["/tagger/0xabc", null],
    ["/nope", null],
    [null, null],
  ])("%j → %j", (path, item) => {
    expect(activeNav(path)).toBe(item);
  });

  it("reads the tag name from a tag path", () => {
    expect(tagFromPathname("/tag/farcaster")).toBe("farcaster");
    expect(tagFromPathname("/tag/%C3%82mnh%E1%BA%A1c")).toBe("Âmnhạc");
    expect(tagFromPathname("/tagger/0xabc")).toBeNull();
    expect(tagFromPathname("/")).toBeNull();
    expect(tagFromPathname(null)).toBeNull();
  });
});

describe("params", () => {
  it("takes the first cursor value", () => {
    expect(cursorParam(undefined)).toBeUndefined();
    expect(cursorParam("")).toBeUndefined();
    expect(cursorParam("abc")).toBe("abc");
    expect(cursorParam(["a", "b"])).toBe("a");
  });
  it("builds the older-page link", () => {
    expect(olderHref("MTc5NTgzODcwMC42OTQx")).toBe("?cursor=MTc5NTgzODcwMC42OTQx");
  });
  it("decodes a percent-encoded segment once; returns malformed input unchanged instead of throwing", () => {
    expect(decodeSegment("%C3%82mnh%E1%BA%A1c")).toBe("Âmnhạc");
    expect(decodeSegment("Âmnhạc")).toBe("Âmnhạc");
    expect(decodeSegment("%E0%A4%A")).toBe("%E0%A4%A");
    expect(decodeSegment("100%")).toBe("100%");
  });
});

describe("hashtag", () => {
  it("adds exactly one #", () => {
    expect(hashtag("Farcaster")).toBe("#Farcaster");
    expect(hashtag("#Farcaster")).toBe("#Farcaster");
  });
});
