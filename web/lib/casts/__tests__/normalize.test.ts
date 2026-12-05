import { describe, expect, it } from "vitest";
import { normalizeCast, normalizeCastHash } from "@/lib/casts/normalize";
import live from "./fixtures/bulk-two-of-three.json";
import synthetic from "./fixtures/synthetic-embeds.json";

describe("normalizeCastHash", () => {
  it("lowercases, trims and adds 0x", () => {
    expect(normalizeCastHash("  0xC8D2266737F8FBEABD13334525FDA63E479EDB27 ")).toBe(
      "0xc8d2266737f8fbeabd13334525fda63e479edb27",
    );
    expect(normalizeCastHash("c8d2266737f8fbeabd13334525fda63e479edb27")).toBe(
      "0xc8d2266737f8fbeabd13334525fda63e479edb27",
    );
  });

  it("rejects anything that is not 20 hex bytes", () => {
    expect(normalizeCastHash("")).toBeNull();
    expect(normalizeCastHash("0x1234")).toBeNull();
    expect(normalizeCastHash("0xzz d2266737f8fbeabd13334525fda63e479edb2")).toBeNull();
    expect(normalizeCastHash("0x95eb67dd89a31d63ce57864183ff2b101d0da6cb,0x00")).toBeNull();
  });
});

describe("normalizeCast on a live Neynar response", () => {
  const [linkCast, imageCast] = live.result.casts.map(normalizeCast);

  it("maps a cast with a link embed and drops counts", () => {
    expect(linkCast).toEqual({
      hash: "0xc8d2266737f8fbeabd13334525fda63e479edb27",
      timestamp: "2026-11-28T19:05:03.000Z",
      text: "Join & Earn $USDC -  10K USDC airdrop Campaign#Defi #clawcaster #Farcaster",
      author: {
        fid: 1078705,
        username: "xthread",
        displayName: "Xthread.net",
        pfpUrl:
          "https://imagedelivery.net/BXluQx4ige9GuW0Ia56BHw/31850cbf-2ad5-4377-1e16-383ca5fd4d00/original",
      },
      embeds: [
        {
          kind: "link",
          url: "https://xthread.net/airdrop",
          title: "~$5M airdrop in $XON Airdrop - Xthread",
          siteName: "xthread.net",
          imageUrl: "https://xthread.net/airdrop.png",
        },
      ],
      channel: null,
    });
  });

  it("treats an imagedelivery.net embed with PENDING metadata as an image", () => {
    expect(imageCast?.embeds).toEqual([
      {
        kind: "image",
        url: "https://imagedelivery.net/BXluQx4ige9GuW0Ia56BHw/548cb2b1-a710-469c-4337-5a324a5cc900/original",
      },
    ]);
    expect(imageCast?.author.username).toBe("yerbearserker");
  });
});

describe("normalizeCast on edge-case embeds", () => {
  const [cast, noTimestamp] = synthetic.result.casts.map(normalizeCast);

  it("maps quoted casts, video, image-by-extension and unknown URLs; drops junk", () => {
    expect(cast?.hash).toBe("0xaaaa000000000000000000000000000000000001");
    expect(cast?.timestamp).toBe("2026-11-27T10:00:00.000Z");
    expect(cast?.author).toEqual({ fid: 1, username: "alice", displayName: "Alice", pfpUrl: null });
    expect(cast?.channel).toEqual({
      id: "tagcaster",
      name: "Tagcaster",
      imageUrl: "https://example.com/ch.png",
    });
    expect(cast?.embeds).toEqual([
      {
        kind: "cast",
        hash: "0xbbbb000000000000000000000000000000000002",
        author: { username: "bob", displayName: "Bob" },
        text: "the quoted cast",
      },
      { kind: "cast", hash: "0xcccc000000000000000000000000000000000003" },
      { kind: "video", url: "https://stream.warpcast.com/v1/video/abc.m3u8" },
      { kind: "image", url: "https://example.com/photo.JPG" },
      { kind: "link", url: "https://example.com/thing" },
    ]);
  });

  it("returns null for a cast without a timestamp", () => {
    expect(noTimestamp).toBeNull();
  });

  it("never throws on garbage", () => {
    for (const raw of [null, undefined, 1, "x", [], {}, { hash: 5 }, { embeds: "nope" }]) {
      expect(normalizeCast(raw)).toBeNull();
    }
  });
});
