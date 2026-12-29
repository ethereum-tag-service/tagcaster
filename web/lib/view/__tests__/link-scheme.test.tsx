import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CastCard } from "@/components/cast-card";
import type { Cast, CastResult } from "@/lib/casts/types";
import type { ViewRecord } from "@/lib/subgraph/types";

const TAGGER = "0xc77d66286d8832112225de79717fbaac4727a901";
const HASH = "0xa90336e7c1a4e7dd475e1580eedcfb981f5865d1";

const RECORD: ViewRecord = {
  id: "6941",
  txHash: "0x4f75572df39928cb7cf80a7072ca325ebc054f000937c8acaff66d1607c133f1",
  timestamp: 1795838700,
  castHash: HASH,
  tagger: TAGGER,
  tags: [
    { id: "16", machineName: "farcaster", display: "#Farcaster", coinAddress: null },
    { id: "20", machineName: "Âmnhạc", display: "#Âmnhạc", coinAddress: null },
  ],
};

const CAST: Cast = {
  hash: HASH,
  timestamp: "2026-11-28T04:05:00.000Z",
  text: "hello #Farcaster and #Âmnhạc",
  author: { fid: 1, username: "yerbearserker", displayName: "Yer", pfpUrl: null },
  embeds: [],
  channel: null,
};

const FOUND = new Map<string, CastResult>([[HASH, { status: "found", cast: CAST, stale: false }]]);
const GONE = new Map<string, CastResult>([[HASH, { status: "unavailable" }]]);

/** Every href in the markup. */
const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1].replaceAll("&amp;", "&"));

// SITE_URL is read when lib/site-metadata loads: load the modules under a known environment.
async function load(env: Record<string, string> = {}) {
  vi.resetModules();
  vi.stubEnv("TAGCASTER_SITE_URL", env.TAGCASTER_SITE_URL ?? "");
  vi.stubEnv("VERCEL_ENV", env.VERCEL_ENV ?? "");
  vi.stubEnv("VERCEL_URL", env.VERCEL_URL ?? "");
  const scheme = await import("@/lib/view/link-scheme");
  const { recordToCard } = await import("@/lib/view/record-to-card");
  return { ...scheme, recordToCard };
}

beforeEach(() => {
  vi.unstubAllEnvs();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("SITE_LINKS", () => {
  it("keeps the site's relative paths", async () => {
    const { SITE_LINKS, tagHref, taggerHref } = await load();
    expect(SITE_LINKS.home).toBe("/");
    expect(SITE_LINKS.about).toBe("/about");
    expect(SITE_LINKS.tagHref("Âmnhạc")).toBe("/tag/%C3%82mnh%E1%BA%A1c");
    expect(SITE_LINKS.taggerHref(TAGGER)).toBe(`/tagger/${TAGGER}`);
    expect(tagHref("farcaster")).toBe("/tag/farcaster");
    expect(taggerHref(TAGGER)).toBe(`/tagger/${TAGGER}`);
  });

  it("is recordToCard's default", async () => {
    const { recordToCard, SITE_LINKS } = await load();
    const card = recordToCard(RECORD, FOUND, "https://sepolia.scan.ets.xyz");
    const explicit = recordToCard(RECORD, FOUND, "https://sepolia.scan.ets.xyz", SITE_LINKS);
    expect(card.taggerHref).toBe(`/tagger/${TAGGER}`);
    expect(card.tagHref("farcaster")).toBe("/tag/farcaster");
    expect(renderToStaticMarkup(<CastCard {...card} />)).toBe(renderToStaticMarkup(<CastCard {...explicit} />));
  });

  it("renders site cards with site links only", async () => {
    const { recordToCard } = await load();
    const html = renderToStaticMarkup(<CastCard {...recordToCard(RECORD, FOUND, "https://sepolia.scan.ets.xyz")} />);
    const internal = hrefs(html).filter((h) => h.startsWith("/"));
    expect(internal).toContain(`/tagger/${TAGGER}`);
    expect(internal).toContain("/tag/farcaster");
    expect(internal).toContain("/tag/%C3%82mnh%E1%BA%A1c");
    expect(internal.some((h) => h.startsWith("/mini"))).toBe(false);
  });
});

describe("MINI_LINKS", () => {
  it("keeps tags and about in the mini app", async () => {
    const { MINI_LINKS, miniTagHref } = await load();
    expect(MINI_LINKS.home).toBe("/mini");
    expect(MINI_LINKS.about).toBe("/mini/about");
    expect(MINI_LINKS.tagHref("Âmnhạc")).toBe("/mini/tag/%C3%82mnh%E1%BA%A1c");
    expect(miniTagHref("farcaster")).toBe("/mini/tag/farcaster");
  });

  it("sends taggers to the tagger page on tagcaster.app", async () => {
    const { MINI_LINKS, siteUrl } = await load();
    expect(MINI_LINKS.taggerHref(TAGGER)).toBe(`https://tagcaster.app/tagger/${TAGGER}`);
    expect(siteUrl("/")).toBe("https://tagcaster.app/");
    expect(siteUrl("/tag/farcaster")).toBe("https://tagcaster.app/tag/farcaster");
  });

  it("follows SITE_URL (TAGCASTER_SITE_URL, or a Vercel preview's own URL)", async () => {
    const custom = await load({ TAGCASTER_SITE_URL: "https://staging.tagcaster.example" });
    expect(custom.MINI_LINKS.taggerHref(TAGGER)).toBe(`https://staging.tagcaster.example/tagger/${TAGGER}`);
    const preview = await load({ VERCEL_ENV: "preview", VERCEL_URL: "tagcaster-abc.vercel.app" });
    expect(preview.siteUrl("/")).toBe("https://tagcaster-abc.vercel.app/");
  });

  it("renders a found cast's hashtags and chips as slim links, the tagger on tagcaster.app", async () => {
    const { recordToCard, MINI_LINKS } = await load();
    const card = recordToCard(RECORD, FOUND, "https://sepolia.scan.ets.xyz", MINI_LINKS);
    const links = hrefs(renderToStaticMarkup(<CastCard {...card} />));
    // Text hashtags and the onchain chips, once each.
    expect(links.filter((h) => h === "/mini/tag/farcaster")).toHaveLength(2);
    expect(links.filter((h) => h === "/mini/tag/%C3%82mnh%E1%BA%A1c")).toHaveLength(2);
    expect(links).toContain(`https://tagcaster.app/tagger/${TAGGER}`);
    // No link to a relative site page: every relative link stays in the mini app.
    expect(links.filter((h) => h.startsWith("/") && !h.startsWith("/mini/"))).toEqual([]);
  });

  it("renders an onchain-only card the same way", async () => {
    const { recordToCard, MINI_LINKS } = await load();
    const card = recordToCard(RECORD, GONE, "https://sepolia.scan.ets.xyz", MINI_LINKS);
    const links = hrefs(renderToStaticMarkup(<CastCard {...card} />));
    expect(links).toContain(`https://tagcaster.app/tagger/${TAGGER}`);
    expect(links).toContain("/mini/tag/farcaster");
    expect(links.filter((h) => h.startsWith("/") && !h.startsWith("/mini/"))).toEqual([]);
  });
});
