import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: vi.fn(),
}));
vi.mock("@/lib/subgraph", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/subgraph")>()),
  getTag: vi.fn(async () => {
    throw new Error("subgraph down");
  }),
  getAllTags: vi.fn(async () => {
    throw new Error("subgraph down");
  }),
}));
// The cards as they are, made to throw in the render-failure tests.
vi.mock("@/lib/og-card", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/og-card")>();
  return { ...original, TagCard: vi.fn(original.TagCard), SiteCard: vi.fn(original.SiteCard) };
});

import { GET as tagOg } from "@/app/(site)/tag/[name]/og/route";
import { GET as tagMiniAppOg } from "@/app/(site)/tag/[name]/og/miniapp/route";
import { GET as siteOg } from "@/app/og/route";
import { after } from "next/server";
import { SiteCard, TagCard } from "@/lib/og-card";
import { getAllTags, getTag, type AllTags, type TagInfo } from "@/lib/subgraph";
import { LINK_PREVIEW_LINE, TAGLINES } from "@/lib/tag-card-layout";
import { SUBGRAPH_DEADLINE_MS, tagCardContent, type TagCardContent } from "@/lib/tag-og-image";

const ctx = (name: string) => ({ params: Promise.resolve({ name }) });

const DAY = "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800";
const MINUTE = "public, max-age=60, s-maxage=60, stale-while-revalidate=60";

/** Width and height from a PNG's IHDR chunk. */
async function pngSize(response: Response): Promise<{ width: number; height: number; bytes: number }> {
  const buf = Buffer.from(await response.arrayBuffer());
  expect(buf.subarray(1, 4).toString("ascii")).toBe("PNG");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bytes: buf.length };
}

const tagInfo = (display: string): TagInfo => ({
  id: "1",
  machineName: display.toLowerCase(),
  displayVersion: `#${display}`,
  coin: null,
});
const allTags = (counts: Record<string, number>): AllTags => ({
  tags: Object.entries(counts).map(([machineName, recordCount], i) => ({
    id: String(i + 1),
    machineName,
    display: `#${machineName}`,
    coinAddress: null,
    recordCount,
  })),
  recordCount: Object.values(counts).reduce((a, b) => a + b, 0),
  firstRecordAt: 1_767_000_000,
});

/** The card's props; fails the test for a missing tag or an invalid name. */
function card(content: TagCardContent | null) {
  if (content?.kind !== "card") throw new Error(`expected a card, got ${JSON.stringify(content)}`);
  return content.props;
}

/** First 16 hex digits of the SHA-256 of a response body. */
async function digest(response: Response): Promise<string> {
  return createHash("sha256").update(Buffer.from(await response.arrayBuffer())).digest("hex").slice(0, 16);
}

afterEach(() => {
  vi.useRealTimers();
});

describe("tag card images on a subgraph outage", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});

  it("/og stays 1200x630 PNG, cached for a minute", async () => {
    const response = await tagOg(new Request("https://x/tag/bitcoin/og?v=2"), ctx("bitcoin"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe(MINUTE);
    expect(await pngSize(response)).toMatchObject({ width: 1200, height: 630 });
  });

  // ASCII only: glyphs the bundled fonts lack (emoji, Japanese) are fetched from Google Fonts at render time, and
  // tests stay off the network. Latin Extended and Vietnamese letters are in the bundled fonts.
  it("/og/miniapp is a 3:2 PNG within Farcaster's limits", async () => {
    for (const name of ["bitcoin", "UniversalWeb3EscrowProtocolXYZab", "a".repeat(200), "CàPhêSữaĐá"]) {
      const response = await tagMiniAppOg(new Request(`https://x/tag/x/og/miniapp`), ctx(encodeURIComponent(name)));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(response.headers.get("cache-control")).toBe(MINUTE);
      const { width, height, bytes } = await pngSize(response);
      expect({ width, height }).toEqual({ width: 1200, height: 800 });
      expect(width * 2).toBe(height * 3);
      expect(bytes).toBeLessThan(10 * 1024 * 1024);
    }
  }, 30_000);

  it("both 404 a name ETS would not accept", async () => {
    expect((await tagOg(new Request("https://x"), ctx("%20"))).status).toBe(404);
    expect((await tagMiniAppOg(new Request("https://x"), ctx("%20"))).status).toBe(404);
  });

  it("draws the URL's name with no chip, and a tagline that needs none", async () => {
    // "bizarrebeasts" hashes to E, which needs the chip.
    const content = await tagCardContent("BizarreBeasts", "miniapp");
    expect(content).toMatchObject({
      kind: "card",
      degraded: true,
      props: { kind: "miniapp", chip: null, line: "You follow people. Now follow this." },
    });
    expect(card(content).layout.lines).toEqual(["#Bizarre", "Beasts"]);
  });
});

describe("tag card content", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});

  it("shows the tag as ETS shows it, the rounded count, and the kind's line", async () => {
    vi.mocked(getTag).mockResolvedValue(tagInfo("BizarreBeasts"));
    vi.mocked(getAllTags).mockResolvedValue(allTags({ bizarrebeasts: 312, gm: 4 }));
    const miniapp = await tagCardContent("bizarrebeasts", "miniapp");
    expect(miniapp).toMatchObject({ kind: "card", degraded: false, props: { chip: "300+ casts", line: TAGLINES[4] } });
    // The display version, split at its capital: two lines at a larger size than one would allow.
    expect(card(miniapp).layout.lines).toEqual(["#Bizarre", "Beasts"]);
    expect(await tagCardContent("bizarrebeasts", "link")).toMatchObject({
      props: { chip: "300+ casts", line: LINK_PREVIEW_LINE },
    });
  });

  it("shows no chip under 10 casts, or for a tag with no records on the channel; not degraded", async () => {
    vi.mocked(getTag).mockResolvedValue(tagInfo("GM"));
    vi.mocked(getAllTags).mockResolvedValue(allTags({ gm: 9 }));
    expect(await tagCardContent("gm", "link")).toMatchObject({ kind: "card", degraded: false, props: { chip: null } });
    vi.mocked(getAllTags).mockResolvedValue(allTags({ farcaster: 40 }));
    expect(await tagCardContent("gm", "link")).toMatchObject({ kind: "card", degraded: false, props: { chip: null } });
  });

  it("is the site card, briefly, when ETS has no such tag, whatever the count", async () => {
    vi.mocked(getTag).mockResolvedValue(null);
    vi.mocked(getAllTags).mockResolvedValue(allTags({ gm: 312 }));
    const missing = { kind: "site", reason: "missing", brief: true };
    expect(await tagCardContent("notatag", "link")).toEqual(missing);
    expect(await tagCardContent("notatag", "miniapp")).toEqual(missing);
    // Missing wins over right-to-left: the tag may be minted soon.
    expect(await tagCardContent(encodeURIComponent("שלום"), "link")).toEqual(missing);
  });

  it("is the site card for a right-to-left name, final when the tag lookup answered", async () => {
    vi.mocked(getAllTags).mockResolvedValue(allTags({}));
    const names = {
      hebrew: "שלום",
      arabic: "مرحبا_بالعالم",
      mixed: "gm_שלום",
      adlam: "\u{1E900}\u{1E923}\u{1E924}",
    };
    for (const name of Object.values(names)) {
      vi.mocked(getTag).mockResolvedValue(tagInfo(name));
      for (const kind of ["link", "miniapp"] as const) {
        expect(await tagCardContent(encodeURIComponent(name), kind)).toEqual({
          kind: "site",
          reason: "right-to-left",
          brief: false,
        });
      }
    }
  });

  it("is the site card for a right-to-left name from the URL during an outage, briefly", async () => {
    vi.mocked(getTag).mockRejectedValue(new Error("down"));
    vi.mocked(getAllTags).mockResolvedValue(allTags({}));
    expect(await tagCardContent(encodeURIComponent("שלום"), "miniapp")).toEqual({
      kind: "site",
      reason: "right-to-left",
      brief: true,
    });
  });

  it("draws the tag card for names with no right-to-left letters", async () => {
    vi.mocked(getAllTags).mockResolvedValue(allTags({}));
    // Arabic-Indic digits are not strong right-to-left characters.
    for (const name of ["BizarreBeasts", "CàPhêSữaĐá", "餃子の気分", "🎉party", "gm\u0663"]) {
      vi.mocked(getTag).mockResolvedValue(tagInfo(name));
      const content = await tagCardContent(encodeURIComponent(name), "link");
      expect(content).toMatchObject({ kind: "card", degraded: false });
      expect(card(content).layout.lines.join("")).toBe(`#${name}`);
    }
  });

  it("shows no chip when the count errors, and is degraded", async () => {
    vi.mocked(getTag).mockResolvedValue(tagInfo("GM"));
    vi.mocked(getAllTags).mockRejectedValue(new Error("Subgraph request timed out"));
    expect(await tagCardContent("gm", "miniapp")).toMatchObject({
      kind: "card",
      degraded: true,
      props: { chip: null, layout: { lines: ["#GM"] } },
    });
  });

  it(`shows no chip when the count takes more than ${SUBGRAPH_DEADLINE_MS} ms, and lets it finish after the response`, async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.mocked(after).mockClear();
    vi.mocked(getTag).mockResolvedValue(tagInfo("GM"));
    vi.mocked(getAllTags).mockReturnValue(new Promise(() => {}));
    const pending = tagCardContent("gm", "miniapp");
    await vi.advanceTimersByTimeAsync(SUBGRAPH_DEADLINE_MS - 1);
    let settled = false;
    void pending.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(after).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({
      kind: "card",
      degraded: true,
      props: { chip: null, layout: { lines: ["#GM"] } },
    });
    // The count read, handed to after() so it reaches the subgraph cache for the next card.
    expect(after).toHaveBeenCalledTimes(1);
    expect(vi.mocked(after).mock.calls[0][0]).toBeInstanceOf(Promise);
  });

  it("does not wait past the deadline for a tag lookup that never answers: the URL's name, degraded", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.mocked(after).mockClear();
    vi.mocked(getTag).mockReturnValue(new Promise(() => {}));
    vi.mocked(getAllTags).mockResolvedValue(allTags({ bizarrebeasts: 312 }));
    const pending = tagCardContent("BizarreBeasts", "link");
    await vi.advanceTimersByTimeAsync(SUBGRAPH_DEADLINE_MS);
    // An outage, not "no such tag": a card with the URL's name, and the count that did answer.
    expect(await pending).toMatchObject({ kind: "card", degraded: true, props: { chip: "300+ casts" } });
    expect(card(await pending).layout.lines.join("")).toBe("#BizarreBeasts");
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("shares one deadline when neither read answers", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.mocked(after).mockClear();
    vi.mocked(getTag).mockReturnValue(new Promise(() => {}));
    vi.mocked(getAllTags).mockReturnValue(new Promise(() => {}));
    const pending = tagCardContent("gm", "miniapp");
    await vi.advanceTimersByTimeAsync(SUBGRAPH_DEADLINE_MS);
    expect(await pending).toMatchObject({ kind: "card", degraded: true, props: { chip: null } });
    expect(after).toHaveBeenCalledTimes(2);
  });

  it("does not hand a read that answered in time to after()", async () => {
    vi.mocked(after).mockClear();
    vi.mocked(getTag).mockResolvedValue(tagInfo("GM"));
    vi.mocked(getAllTags).mockResolvedValue(allTags({ gm: 312 }));
    await tagCardContent("gm", "link");
    expect(after).not.toHaveBeenCalled();
  });

  it("is degraded when only the tag lookup fails, even with the chip", async () => {
    vi.mocked(getTag).mockRejectedValue(new Error("down"));
    vi.mocked(getAllTags).mockResolvedValue(allTags({ gm: 312 }));
    expect(await tagCardContent("GM", "link")).toMatchObject({
      kind: "card",
      degraded: true,
      props: { chip: "300+ casts" },
    });
  });

  it("caches a full card for a day and a degraded one for a minute, on both sizes", async () => {
    vi.mocked(getTag).mockResolvedValue(tagInfo("GM"));
    vi.mocked(getAllTags).mockResolvedValue(allTags({ gm: 312, tiny: 3 }));
    const og = await tagOg(new Request("https://x/tag/gm/og?v=2"), ctx("gm"));
    expect(og.headers.get("cache-control")).toBe(DAY);
    expect(og.headers.get("content-type")).toBe("image/png");
    expect(await pngSize(og)).toMatchObject({ width: 1200, height: 630 });
    const mini = await tagMiniAppOg(new Request("https://x/tag/gm/og/miniapp?v=2"), ctx("gm"));
    expect(mini.headers.get("cache-control")).toBe(DAY);
    expect(await pngSize(mini)).toMatchObject({ width: 1200, height: 800 });
    // Under 10 casts is a full card: the normal header.
    expect((await tagOg(new Request("https://x"), ctx("tiny"))).headers.get("cache-control")).toBe(DAY);

    vi.mocked(getAllTags).mockRejectedValue(new Error("down"));
    for (const route of [tagOg, tagMiniAppOg]) {
      expect((await route(new Request("https://x"), ctx("gm"))).headers.get("cache-control")).toBe(MINUTE);
    }
    vi.mocked(getAllTags).mockResolvedValue(allTags({ gm: 312 }));
    vi.mocked(getTag).mockRejectedValue(new Error("down"));
    for (const route of [tagOg, tagMiniAppOg]) {
      expect((await route(new Request("https://x"), ctx("gm"))).headers.get("cache-control")).toBe(MINUTE);
    }
  }, 30_000);

  it("draws the site card for a tag ETS does not have, status 200, cached for a minute", async () => {
    vi.mocked(getTag).mockResolvedValue(null);
    vi.mocked(getAllTags).mockResolvedValue(allTags({ gm: 312 }));
    const og = await tagOg(new Request("https://x/tag/notatag/og?v=2"), ctx("notatag"));
    expect(og.status).toBe(200);
    expect(og.headers.get("content-type")).toBe("image/png");
    expect(og.headers.get("cache-control")).toBe(MINUTE);
    // The same image as /og.
    expect(await digest(og)).toBe(await digest(await siteOg()));

    const mini = await tagMiniAppOg(new Request("https://x/tag/notatag/og/miniapp?v=2"), ctx("notatag"));
    expect(mini.status).toBe(200);
    expect(mini.headers.get("cache-control")).toBe(MINUTE);
    expect(await pngSize(mini)).toMatchObject({ width: 1200, height: 800 });
  }, 30_000);

  it("draws the site card for a right-to-left name without trying the tag card, cached by the lookup", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(getAllTags).mockResolvedValue(allTags({}));
    vi.mocked(TagCard).mockClear();
    vi.mocked(getTag).mockResolvedValue(null);
    const siteMini = await digest(await tagMiniAppOg(new Request("https://x"), ctx("notatag")));
    const siteLink = await digest(await siteOg());

    for (const name of ["שלום", "مرحبا", "gm_שלום", "\u{1E900}\u{1E923}"]) {
      const segment = encodeURIComponent(name);
      vi.mocked(getTag).mockResolvedValue(tagInfo(name));
      const og = await tagOg(new Request(`https://x/tag/${segment}/og?v=2`), ctx(segment));
      expect(og.status).toBe(200);
      expect(og.headers.get("content-type")).toBe("image/png");
      expect(og.headers.get("cache-control")).toBe(DAY);
      expect(await digest(og)).toBe(siteLink);
      const mini = await tagMiniAppOg(new Request(`https://x/tag/${segment}/og/miniapp?v=2`), ctx(segment));
      expect(mini.headers.get("cache-control")).toBe(DAY);
      expect(await digest(mini)).toBe(siteMini);

      vi.mocked(getTag).mockRejectedValue(new Error("down"));
      for (const route of [tagOg, tagMiniAppOg]) {
        expect((await route(new Request("https://x"), ctx(segment))).headers.get("cache-control")).toBe(MINUTE);
      }
    }
    // Decided before drawing: the tag card is never tried, and nothing fails.
    expect(TagCard).not.toHaveBeenCalled();
    expect(logged).not.toHaveBeenCalledWith(expect.stringContaining("tag card render"));
  }, 60_000);
});

describe("tag card images when drawing fails", () => {
  it("draws the site card, cached for a minute, when the tag card fails to draw", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(getTag).mockResolvedValue(tagInfo("GM"));
    vi.mocked(getAllTags).mockResolvedValue(allTags({ gm: 312 }));
    // E.g. a fallback font next/og cannot read (Arabic).
    vi.mocked(TagCard).mockImplementation(() => {
      throw new Error("lookupType: 5 - substFormat: 3 is not yet supported");
    });
    const og = await tagOg(new Request("https://x/tag/gm/og?v=2"), ctx("gm"));
    expect(og.status).toBe(200);
    expect(og.headers.get("content-type")).toBe("image/png");
    expect(og.headers.get("cache-control")).toBe(MINUTE);
    expect(await digest(og)).toBe(await digest(await siteOg()));

    const mini = await tagMiniAppOg(new Request("https://x/tag/gm/og/miniapp?v=2"), ctx("gm"));
    expect(mini.status).toBe(200);
    expect(mini.headers.get("cache-control")).toBe(MINUTE);
    expect(await pngSize(mini)).toMatchObject({ width: 1200, height: 800 });
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("[viewer] tag card render: lookupType: 5"));
  }, 30_000);

  it("fails the request, with no day-long cache header, when the site card fails to draw too", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(getTag).mockResolvedValue(tagInfo("GM"));
    vi.mocked(getAllTags).mockResolvedValue(allTags({ gm: 312 }));
    vi.mocked(TagCard).mockImplementation(() => {
      throw new Error("tag card broken");
    });
    vi.mocked(SiteCard).mockImplementation(() => {
      throw new Error("site card broken");
    });
    // The route throws instead of answering: no response, so no cache header of ours (Next.js answers 500).
    await expect(tagOg(new Request("https://x/tag/gm/og?v=2"), ctx("gm"))).rejects.toThrow("site card broken");
    await expect(tagMiniAppOg(new Request("https://x/tag/gm/og/miniapp"), ctx("gm"))).rejects.toThrow(
      "site card broken",
    );
  }, 30_000);

  it("draws the site card for a missing tag; when that fails, the request fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(getTag).mockResolvedValue(null);
    vi.mocked(getAllTags).mockResolvedValue(allTags({}));
    vi.mocked(SiteCard).mockImplementation(() => {
      throw new Error("site card broken");
    });
    await expect(tagOg(new Request("https://x/tag/notatag/og"), ctx("notatag"))).rejects.toThrow("site card broken");
  }, 30_000);
});
