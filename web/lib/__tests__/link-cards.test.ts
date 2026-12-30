import { describe, expect, it } from "vitest";
import { SITE_DESCRIPTION } from "@/lib/site";
import { SITE_IMAGE_PATH, pageMetadata, shareTitle, tagImagePath, taggerImagePath } from "@/lib/site-metadata";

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
