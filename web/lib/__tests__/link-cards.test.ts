import { describe, expect, it } from "vitest";
import { OG_TEXT_WIDTH, tagFontSize, tagWidthEm } from "@/lib/og-card";
import { SITE_DESCRIPTION } from "@/lib/site";
import { SITE_IMAGE_PATH, pageMetadata, shareTitle, tagImagePath, taggerImagePath } from "@/lib/site-metadata";

describe("tagFontSize", () => {
  it("uses the largest size for a short tag", () => {
    expect(tagFontSize("bitcoin")).toBe(168);
    expect(tagFontSize("gm")).toBe(168);
  });

  it("keeps a tag on one line down to the minimum size, whatever its characters", () => {
    for (const char of ["M", "W", "m", "l", "0", "_", "気"]) {
      for (let length = 1; length <= 40; length++) {
        const tag = char.repeat(length);
        const size = tagFontSize(tag);
        if (size > 56) expect(tagWidthEm(tag) * size).toBeLessThanOrEqual(OG_TEXT_WIDTH);
      }
    }
  });

  it("fits the longest live tags on one line", () => {
    for (const tag of ["UniversalWeb3EscrowProtocol", "ReceiveFacebookPayments", "華岡金融法研討會"]) {
      expect(tagWidthEm(tag) * tagFontSize(tag)).toBeLessThanOrEqual(OG_TEXT_WIDTH);
    }
  });

  it("sizes by glyph width, not character count", () => {
    expect(tagFontSize("M".repeat(20))).toBeLessThan(tagFontSize("l".repeat(20)));
  });

  it("never grows as the tag gets longer, and never drops below the minimum", () => {
    for (let length = 2; length <= 200; length++) {
      expect(tagFontSize("a".repeat(length))).toBeLessThanOrEqual(tagFontSize("a".repeat(length - 1)));
      expect(tagFontSize("a".repeat(length))).toBeGreaterThanOrEqual(56);
    }
  });
});

describe("image paths", () => {
  it("encodes the tag name", () => {
    expect(tagImagePath("bitcoin")).toBe("/tag/bitcoin/og");
    expect(tagImagePath("餃子の気分")).toBe("/tag/%E9%A4%83%E5%AD%90%E3%81%AE%E6%B0%97%E5%88%86/og");
  });

  it("puts the tagger's address in the path", () => {
    const address = "0xd0883ec0d40106dbf99bb457a2a97e81444df026";
    expect(taggerImagePath(address)).toBe(`/tagger/${address}/og`);
  });
});

describe("pageMetadata", () => {
  const meta = pageMetadata("#bitcoin", "/tag/bitcoin", tagImagePath("bitcoin"));

  it("adds the site name to a page's share title, not to the site's own", () => {
    expect(shareTitle("#bitcoin")).toBe("#bitcoin · Tagcaster");
    expect(shareTitle("Tagcaster")).toBe("Tagcaster");
  });

  it("states the title, description and site name in the Open Graph and Twitter fields", () => {
    expect(meta.title).toBe("#bitcoin");
    expect(meta.description).toBe(SITE_DESCRIPTION);
    expect(meta.openGraph).toMatchObject({
      title: "#bitcoin · Tagcaster",
      description: SITE_DESCRIPTION,
      siteName: "Tagcaster",
      url: "/tag/bitcoin",
    });
    expect(meta.twitter).toMatchObject({ card: "summary_large_image", title: "#bitcoin · Tagcaster" });
  });

  it("names the page's own image, with the share title as its alt text", () => {
    const image = { url: "/tag/bitcoin/og", width: 1200, height: 630, alt: "#bitcoin · Tagcaster" };
    expect(meta.openGraph?.images).toMatchObject([image]);
    expect(meta.twitter?.images).toMatchObject([image]);
  });

  it("falls back to the site image", () => {
    expect(pageMetadata("Tags", "/tags").openGraph?.images).toMatchObject([{ url: SITE_IMAGE_PATH }]);
  });

  it("sets the canonical URL to the page path", () => {
    expect(meta.alternates?.canonical).toBe("/tag/bitcoin");
  });
});
