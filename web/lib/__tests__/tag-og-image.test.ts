import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/subgraph", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/subgraph")>()),
  getTag: vi.fn(async () => {
    throw new Error("subgraph down");
  }),
}));

import { GET as tagOg } from "@/app/(site)/tag/[name]/og/route";
import { GET as tagMiniAppOg } from "@/app/(site)/tag/[name]/og/miniapp/route";

const ctx = (name: string) => ({ params: Promise.resolve({ name }) });

/** Width and height from a PNG's IHDR chunk. */
async function pngSize(response: Response): Promise<{ width: number; height: number; bytes: number }> {
  const buf = Buffer.from(await response.arrayBuffer());
  expect(buf.subarray(1, 4).toString("ascii")).toBe("PNG");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bytes: buf.length };
}

describe("tag card images on a subgraph outage", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});

  it("/og stays 1200x630 PNG", async () => {
    const response = await tagOg(new Request("https://x/tag/bitcoin/og"), ctx("bitcoin"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(await pngSize(response)).toMatchObject({ width: 1200, height: 630 });
  });

  // ASCII only: glyphs the bundled fonts lack (emoji, Japanese) are fetched from Google Fonts at render time, and
  // tests stay off the network.
  it("/og/miniapp is a 3:2 PNG within Farcaster's limits", async () => {
    for (const name of ["bitcoin", "UniversalWeb3EscrowProtocolXYZab"]) {
      const response = await tagMiniAppOg(new Request(`https://x/tag/${name}/og/miniapp`), ctx(name));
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
});
