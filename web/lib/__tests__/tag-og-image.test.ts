import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/subgraph", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/subgraph")>()),
  getTag: vi.fn(async () => {
    throw new Error("subgraph down");
  }),
  getAllTags: vi.fn(async () => {
    throw new Error("subgraph down");
  }),
}));

import { GET as tagOg } from "@/app/(site)/tag/[name]/og/route";
import { GET as tagMiniAppOg } from "@/app/(site)/tag/[name]/og/miniapp/route";
import { getAllTags, getTag, type AllTags, type TagInfo } from "@/lib/subgraph";
import { LINK_PREVIEW_LINE, TAGLINES } from "@/lib/tag-card-layout";
import { CAST_COUNT_TIMEOUT_MS, tagCardProps } from "@/lib/tag-og-image";

const ctx = (name: string) => ({ params: Promise.resolve({ name }) });

/** Width and height from a PNG's IHDR chunk. */
async function pngSize(response: Response): Promise<{ width: number; height: number; bytes: number }> {
  const buf = Buffer.from(await response.arrayBuffer());
  expect(buf.subarray(1, 4).toString("ascii")).toBe("PNG");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bytes: buf.length };
}

const tagInfo = (display: string): TagInfo => ({ id: "1", machineName: display.toLowerCase(), displayVersion: `#${display}`, coin: null });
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

afterEach(() => {
  vi.useRealTimers();
});

describe("tag card images on a subgraph outage", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});

  it("/og stays 1200x630 PNG", async () => {
    const response = await tagOg(new Request("https://x/tag/bitcoin/og"), ctx("bitcoin"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800",
    );
    expect(await pngSize(response)).toMatchObject({ width: 1200, height: 630 });
  });

  // ASCII only: glyphs the bundled fonts lack (emoji, Japanese) are fetched from Google Fonts at render time, and
  // tests stay off the network. Latin Extended and Vietnamese letters are in the bundled fonts.
  it("/og/miniapp is a 3:2 PNG within Farcaster's limits", async () => {
    for (const name of ["bitcoin", "UniversalWeb3EscrowProtocolXYZab", "a".repeat(200), "CàPhêSữaĐá"]) {
      const response = await tagMiniAppOg(new Request(`https://x/tag/x/og/miniapp`), ctx(encodeURIComponent(name)));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(response.headers.get("cache-control")).toContain("max-age=3600");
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
    const props = await tagCardProps("BizarreBeasts", "miniapp");
    expect(props).toMatchObject({ kind: "miniapp", chip: null, line: "You follow people. Now follow this." });
    expect(props?.layout.lines).toEqual(["#Bizarre", "Beasts"]);
  });
});

describe("tag card content", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});

  it("shows the tag as ETS shows it, the rounded count, and the kind's line", async () => {
    vi.mocked(getTag).mockResolvedValue(tagInfo("BizarreBeasts"));
    vi.mocked(getAllTags).mockResolvedValue(allTags({ bizarrebeasts: 312, gm: 4 }));
    const miniapp = await tagCardProps("bizarrebeasts", "miniapp");
    expect(miniapp).toMatchObject({ chip: "300+ casts", line: TAGLINES[4] });
    // The display version, split at its capital: two lines at a larger size than one would allow.
    expect(miniapp?.layout.lines).toEqual(["#Bizarre", "Beasts"]);
    expect(await tagCardProps("bizarrebeasts", "link")).toMatchObject({ chip: "300+ casts", line: LINK_PREVIEW_LINE });
  });

  it("shows no chip under 10 casts, or for a tag with no records on the channel", async () => {
    vi.mocked(getTag).mockResolvedValue(tagInfo("GM"));
    vi.mocked(getAllTags).mockResolvedValue(allTags({ gm: 9 }));
    expect(await tagCardProps("gm", "link")).toMatchObject({ chip: null });
    expect(await tagCardProps("farcaster", "link")).toMatchObject({ chip: null });
  });

  it("shows no chip when the count errors", async () => {
    vi.mocked(getTag).mockResolvedValue(tagInfo("GM"));
    vi.mocked(getAllTags).mockRejectedValue(new Error("Subgraph request timed out"));
    expect(await tagCardProps("gm", "miniapp")).toMatchObject({ chip: null, layout: { lines: ["#GM"] } });
  });

  it(`shows no chip when the count takes more than ${CAST_COUNT_TIMEOUT_MS} ms`, async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.mocked(getTag).mockResolvedValue(tagInfo("GM"));
    vi.mocked(getAllTags).mockReturnValue(new Promise(() => {}));
    const pending = tagCardProps("gm", "miniapp");
    await vi.advanceTimersByTimeAsync(CAST_COUNT_TIMEOUT_MS - 1);
    let settled = false;
    void pending.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({ chip: null, layout: { lines: ["#GM"] } });
  });

  it("returns an image of each size with the chip", async () => {
    vi.mocked(getTag).mockResolvedValue(tagInfo("GM"));
    vi.mocked(getAllTags).mockResolvedValue(allTags({ gm: 312 }));
    expect(await pngSize(await tagOg(new Request("https://x"), ctx("gm")))).toMatchObject({ width: 1200, height: 630 });
    expect(await pngSize(await tagMiniAppOg(new Request("https://x"), ctx("gm")))).toMatchObject({
      width: 1200,
      height: 800,
    });
  }, 30_000);
});
