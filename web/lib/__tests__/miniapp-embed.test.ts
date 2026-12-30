import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { generateMetadata as siteTagMetadata } from "@/app/(site)/tag/[name]/page";
import { generateMetadata as miniTagMetadata } from "@/app/mini/tag/[name]/page";
import { normalizeMachineName } from "@/lib/subgraph";
import {
  BUTTON_TITLE_MAX,
  EMBED_URL_MAX,
  miniAppEmbedMetadata,
  openTagButtonTitle,
  tagMiniAppEmbed,
  type MiniAppEmbed,
} from "@/lib/miniapp-embed";
import {
  SPLASH_BACKGROUND_COLOR as MANIFEST_SPLASH_BACKGROUND_COLOR,
  SPLASH_IMAGE_PATH as MANIFEST_SPLASH_IMAGE_PATH,
} from "@/lib/farcaster-manifest";
import { SITE_URL, tagImagePath, tagMiniAppImagePath } from "@/lib/site-metadata";

const absoluteLength = (path: string) => new URL(path, SITE_URL).toString().length;

const tagProps =(name: string) => ({ params: Promise.resolve({ name }), searchParams: Promise.resolve({}) });

function embedOf(meta: { other?: Record<string, unknown> }): MiniAppEmbed {
  const content = meta.other?.["fc:miniapp"];
  expect(typeof content).toBe("string");
  return JSON.parse(content as string) as MiniAppEmbed;
}

describe("openTagButtonTitle", () => {
  it("is 'Open #tag' when it fits", () => {
    expect(openTagButtonTitle("bitcoin")).toBe("Open #bitcoin");
    expect(openTagButtonTitle("#bitcoin")).toBe("Open #bitcoin");
  });

  it("cuts the longest ASCII tag (32 bytes) to 32 characters with an ellipsis", () => {
    const tag = "UniversalWeb3EscrowProtocolXYZab";
    expect(new TextEncoder().encode(tag).length).toBe(32);
    const title = openTagButtonTitle(tag);
    expect(title).toBe("Open #UniversalWeb3EscrowProtoc…");
    expect(title.length).toBe(BUTTON_TITLE_MAX);
  });

  it("keeps a tag of exactly 26 characters whole (6 + 26 = 32)", () => {
    const tag = "a".repeat(26);
    expect(openTagButtonTitle(tag)).toBe(`Open #${tag}`);
    expect(openTagButtonTitle(`${tag}b`)).toHaveLength(BUTTON_TITLE_MAX);
    expect(openTagButtonTitle(`${tag}b`).endsWith("…")).toBe(true);
  });

  it("handles emoji and non-Latin tags without splitting a character", () => {
    expect(openTagButtonTitle("🔥")).toBe("Open #🔥");
    expect(openTagButtonTitle("餃子の気分")).toBe("Open #餃子の気分");
    // 8 emoji of 4 UTF-8 bytes: a 32-byte tag. Each is 2 UTF-16 units.
    const fire = "🔥".repeat(8);
    expect(openTagButtonTitle(fire)).toBe(`Open #${fire}`);
    // A family emoji is one grapheme of 11 UTF-16 units: kept whole or dropped, never cut.
    const family = "👨‍👩‍👧‍👦";
    const title = openTagButtonTitle(family.repeat(3));
    expect(title.length).toBeLessThanOrEqual(BUTTON_TITLE_MAX);
    expect(title).toBe(`Open #${family}${family}…`);
    for (const tag of ["华冈金融法研讨会华冈金融法研讨会华冈金融法研讨会华冈", "κόσμεκόσμεκόσμεκόσμεκόσμεκόσμε", "é".repeat(40)]) {
      expect(openTagButtonTitle(tag).length).toBeLessThanOrEqual(BUTTON_TITLE_MAX);
    }
  });

  it("keeps combining marks with their letter", () => {
    const e = "é"; // é as e + combining acute: one grapheme, 2 units
    const title = openTagButtonTitle(e.repeat(20));
    expect(title.length).toBeLessThanOrEqual(BUTTON_TITLE_MAX);
    expect(title.replace(/…$/, "").endsWith("́")).toBe(true);
  });
});

/** The embed for a tag that has one. */
function embedFor(machineName: string, name: string): MiniAppEmbed {
  const embed = tagMiniAppEmbed(machineName, name);
  if (!embed) throw new Error(`no embed for ${machineName}`);
  return embed;
}

describe("tagMiniAppEmbed", () => {
  const embed = embedFor("bitcoin", "#bitcoin");

  it("follows the miniapp-core embed schema: version 1, https URLs, launch_miniapp", () => {
    expect(embed.version).toBe("1");
    expect(embed.button.action.type).toBe("launch_miniapp");
    expect(embed.button.action.name).toBe("Tagcaster");
    for (const url of [embed.imageUrl, embed.button.action.url, embed.button.action.splashImageUrl]) {
      expect(url.startsWith("https://")).toBe(true);
      expect(url.length).toBeLessThanOrEqual(1024);
    }
    expect(embed.button.action.splashBackgroundColor).toMatch(/^#[0-9a-f]{6}$/i);
    expect(embed.button.title.length).toBeLessThanOrEqual(BUTTON_TITLE_MAX);
  });

  it("launches the tag's slim page and shows the 3:2 image, on SITE_URL", () => {
    expect(embed.button.action.url).toBe(`${SITE_URL}/mini/tag/bitcoin`);
    expect(embed.imageUrl).toBe(`${SITE_URL}/tag/bitcoin/og/miniapp?v=2`);
    expect(embed.button.title).toBe("Open #bitcoin");
  });

  it("uses the manifest's splash: /splash.png on the site ground", () => {
    expect(embed.button.action.splashImageUrl).toBe(`${SITE_URL}/splash.png`);
    expect(embed.button.action.splashBackgroundColor).toBe("#f7f6f3");
    expect(embed.button.action.splashImageUrl).toBe(new URL(MANIFEST_SPLASH_IMAGE_PATH, SITE_URL).toString());
    expect(embed.button.action.splashBackgroundColor).toBe(MANIFEST_SPLASH_BACKGROUND_COLOR);
  });

  it("encodes a non-Latin tag in its URLs", () => {
    const e = embedFor("餃子の気分", "#餃子の気分");
    expect(e.button.action.url).toBe(`${SITE_URL}/mini/tag/%E9%A4%83%E5%AD%90%E3%81%AE%E6%B0%97%E5%88%86`);
    expect(e.imageUrl).toBe(`${SITE_URL}${tagMiniAppImagePath("餃子の気分")}`);
    expect(e.button.title).toBe("Open #餃子の気分");
  });

  it("is left out when a URL would pass 1024 characters (long CJK name), kept for a normal tag", () => {
    // 200 UTF-16 units, the most normalizeMachineName allows: each character is 9 characters percent-encoded.
    const long = "餃".repeat(200);
    expect(normalizeMachineName(long)).toBe(long);
    expect(absoluteLength(tagMiniAppImagePath(long))).toBeGreaterThan(EMBED_URL_MAX);
    expect(tagMiniAppEmbed(long, `#${long}`)).toBeUndefined();
    expect(miniAppEmbedMetadata(tagMiniAppEmbed(long, `#${long}`))).toEqual({});
    // Just under the limit on both URLs: kept, and every URL within 1024.
    const fits = "餃".repeat(100);
    const kept = embedFor(fits, `#${fits}`);
    for (const url of [kept.imageUrl, kept.button.action.url]) expect(url.length).toBeLessThanOrEqual(EMBED_URL_MAX);
    expect(miniAppEmbedMetadata(embedFor("bitcoin", "#bitcoin")).other?.["fc:miniapp"]).toBeTypeOf("string");
  });

  it("the site tag page carries no embed for a name whose URLs are too long", async () => {
    const meta = await siteTagMetadata(tagProps(encodeURIComponent("餃".repeat(200))));
    expect(meta.other).toBeUndefined();
    expect(meta.alternates?.canonical).toBeDefined();
  });

  it("is written as the fc:miniapp meta tag only (no fc:frame)", () => {
    const { other } = miniAppEmbedMetadata(embed);
    expect(Object.keys(other ?? {})).toEqual(["fc:miniapp"]);
    expect(JSON.parse(other?.["fc:miniapp"] as string)).toEqual(embed);
  });
});

describe("tag page metadata", () => {
  it("site /tag/[name] carries the embed, from the URL name, and keeps its link preview", async () => {
    const meta = await siteTagMetadata(tagProps("Farcaster"));
    const embed = embedOf(meta);
    expect(embed.button.title).toBe("Open #Farcaster");
    expect(embed.button.action.url).toBe(`${SITE_URL}/mini/tag/farcaster`);
    expect(embed.imageUrl).toBe(`${SITE_URL}/tag/farcaster/og/miniapp?v=2`);
    // The Open Graph and Twitter image stay the 1200x630 card, versioned; the page's own URLs are not.
    const image = { url: "/tag/farcaster/og?v=2", width: 1200, height: 630 };
    expect(tagImagePath("farcaster")).toBe(image.url);
    expect(meta.openGraph).toMatchObject({ url: "/tag/farcaster" });
    expect(meta.openGraph?.images).toMatchObject([image]);
    expect(meta.twitter?.images).toMatchObject([image]);
    expect(meta.alternates?.canonical).toBe("/tag/farcaster");
  });

  it("an emoji tag gets a working embed", async () => {
    const embed = embedOf(await siteTagMetadata(tagProps(encodeURIComponent("🔥"))));
    expect(embed.button.title).toBe("Open #🔥");
    expect(embed.button.action.url).toBe(`${SITE_URL}/mini/tag/${encodeURIComponent("🔥")}`);
  });

  it("an invalid name gets no embed", async () => {
    const meta = await siteTagMetadata(tagProps("%20"));
    expect(meta.other).toBeUndefined();
  });

  it("the slim page does not carry it", async () => {
    expect((await miniTagMetadata(tagProps("farcaster"))).other).toBeUndefined();
  });
});
