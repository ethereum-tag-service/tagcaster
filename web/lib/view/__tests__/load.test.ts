import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ViewRecord } from "@/lib/subgraph/types";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => {
  class SubgraphError extends Error {
    readonly code: string;
    constructor(code: string, message: string) {
      super(message);
      this.name = "SubgraphError";
      this.code = code;
    }
  }
  const NOT_FOUND = new Error("NEXT_NOT_FOUND");
  return {
    SubgraphError,
    NOT_FOUND,
    notFound: vi.fn(() => {
      throw NOT_FOUND;
    }),
    getCasts: vi.fn(),
  };
});

vi.mock("@/lib/subgraph", () => ({ SubgraphError: mocks.SubgraphError, PAGE_SIZE: 20 }));
vi.mock("@/lib/casts", () => ({ getCasts: mocks.getCasts }));
vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));

import { MAX_REFILL_PAGES, loadFeed, loadSubgraph } from "@/lib/view/load";

const HASH = "0xa90336e7c1a4e7dd475e1580eedcfb981f5865d1";

function record(id: string, castHash: string | null = HASH): ViewRecord {
  return {
    id,
    txHash: "0x4f75572df39928cb7cf80a7072ca325ebc054f000937c8acaff66d1607c133f1",
    timestamp: 1795838700,
    castHash,
    tagger: "0xc77d66286d8832112225de79717fbaac4727a901",
    tags: [{ id: "16", machineName: "farcaster", display: "#Farcaster", coinAddress: null }],
  };
}

beforeEach(() => {
  mocks.notFound.mockClear();
  mocks.getCasts.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("loadSubgraph", () => {
  it("returns the value on success", async () => {
    await expect(loadSubgraph("t", async () => 42)).resolves.toEqual({ ok: true, value: 42 });
  });

  it("turns a SubgraphError into { ok: false }", async () => {
    for (const code of ["network", "timeout", "http", "graphql", "invalid_response", "config"]) {
      const result = await loadSubgraph("t", async () => {
        throw new mocks.SubgraphError(code, "down");
      });
      expect(result).toEqual({ ok: false });
    }
    expect(mocks.notFound).not.toHaveBeenCalled();
  });

  it("calls notFound() for invalid_input", async () => {
    await expect(
      loadSubgraph("t", async () => {
        throw new mocks.SubgraphError("invalid_input", "bad cursor");
      }),
    ).rejects.toBe(mocks.NOT_FOUND);
    expect(mocks.notFound).toHaveBeenCalledTimes(1);
  });

  it("rethrows any other error", async () => {
    const boom = new TypeError("boom");
    await expect(
      loadSubgraph("t", async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);
    expect(mocks.notFound).not.toHaveBeenCalled();
  });
});

describe("loadFeed", () => {
  it("passes a feed outage through as { ok: false } without hydrating", async () => {
    const result = await loadFeed("t", async () => {
      throw new mocks.SubgraphError("network", "down");
    });
    expect(result).toEqual({ ok: false });
    expect(mocks.getCasts).not.toHaveBeenCalled();
  });

  it("leaves every card onchain-only (fetch_failed) when getCasts throws", async () => {
    mocks.getCasts.mockRejectedValue(new Error("neynar down"));
    const result = await loadFeed("t", async () => ({ records: [record("1"), record("2")], nextCursor: "abc" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.nextCursor).toBe("abc");
    expect(result.value.cards.map((c) => c.key)).toEqual(["1", "2"]);
    for (const { props } of result.value.cards) {
      expect(props.cast).toEqual({ state: "unavailable", reason: "fetch_failed" });
      expect(props.links.farcaster).toBeNull();
    }
  });

  it("leaves out records whose cast was deleted, counts them, and keeps the cursor", async () => {
    const GONE = "0x7c883be8c1a4e7dd475e1580eedcfb981f5865d1";
    const FAILED = "0x42f63af1c1a4e7dd475e1580eedcfb981f5865d1";
    mocks.getCasts.mockResolvedValue(
      new Map([
        [GONE, { status: "not_found" }],
        [FAILED, { status: "unavailable" }],
      ]),
    );
    const result = await loadFeed("t", async () => ({
      records: [record("1", GONE), record("2", FAILED), record("3", GONE.toUpperCase().replace("0X", "0x"))],
      nextCursor: null,
    }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.cards.map((c) => c.key)).toEqual(["2"]);
    expect(result.value.cards[0].props.cast).toEqual({ state: "unavailable", reason: "fetch_failed" });
    expect(result.value.hiddenDeleted).toBe(2);
    expect(result.value.nextCursor).toBeNull();
  });

  describe("refill after deletions", () => {
    const GONE = "0x7c883be8c1a4e7dd475e1580eedcfb981f5865d1";
    const page = (prefix: string, gone: number, nextCursor: string | null) => ({
      records: Array.from({ length: 20 }, (_, i) => record(`${prefix}${i}`, i < gone ? GONE : HASH)),
      nextCursor,
    });
    beforeEach(() => {
      mocks.getCasts.mockResolvedValue(new Map([[GONE, { status: "not_found" }]]));
    });

    it("reads older pages until the page is full, and hands on the last page's cursor", async () => {
      const read = vi.fn(async (cursor?: string) =>
        cursor === undefined ? page("a", 15, "c1") : cursor === "c1" ? page("b", 10, "c2") : page("c", 0, "c3"),
      );
      const result = await loadFeed("t", read);
      expect(read.mock.calls.map((c) => c[0])).toEqual([undefined, "c1", "c2"]);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      // 5 + 10 + 20 cards: refill pages are appended whole, in order.
      expect(result.value.cards).toHaveLength(35);
      expect(result.value.cards[0].key).toBe("a15");
      expect(result.value.cards[5].key).toBe("b10");
      expect(new Set(result.value.cards.map((c) => c.key)).size).toBe(35);
      expect(result.value.hiddenDeleted).toBe(25);
      expect(result.value.nextCursor).toBe("c3");
    });

    it("stops after MAX_REFILL_PAGES extra pages, and at the end of the feed", async () => {
      const allGone = vi.fn(async (cursor?: string) => page(cursor ?? "first", 20, `${cursor ?? "c"}x`));
      const capped = await loadFeed("t", allGone);
      expect(allGone).toHaveBeenCalledTimes(1 + MAX_REFILL_PAGES);
      expect(capped.ok && capped.value.cards).toEqual([]);
      expect(capped.ok && capped.value.nextCursor).toBe("cxxxx");

      const ends = vi.fn(async (cursor?: string) => page(cursor ?? "first", 19, cursor ? null : "c1"));
      const short = await loadFeed("t", ends);
      expect(ends).toHaveBeenCalledTimes(2);
      expect(short.ok && short.value.cards).toHaveLength(2);
      expect(short.ok && short.value.nextCursor).toBeNull();
    });

    it("does not refill a full page, or a page that is short for another reason", async () => {
      const full = vi.fn(async () => page("a", 0, "c1"));
      await loadFeed("t", full);
      expect(full).toHaveBeenCalledTimes(1);

      const lastPage = vi.fn(async () => ({ records: [record("1")], nextCursor: "c1" }));
      await loadFeed("t", lastPage);
      expect(lastPage).toHaveBeenCalledTimes(1);
    });

    it("keeps the page and its own cursor when a refill read fails", async () => {
      const read = vi.fn(async (cursor?: string) => {
        if (cursor) throw new mocks.SubgraphError("timeout", "slow");
        return page("a", 15, "c1");
      });
      const result = await loadFeed("t", read);
      expect(result.ok && result.value.cards).toHaveLength(5);
      expect(result.ok && result.value.nextCursor).toBe("c1");
    });
  });

  it("hydrates found casts and skips getCasts for a page with no cast hashes", async () => {
    const empty = await loadFeed("t", async () => ({ records: [record("1", null)], nextCursor: null }));
    expect(mocks.getCasts).not.toHaveBeenCalled();
    expect(empty.ok && empty.value.cards[0].props.cast).toEqual({ state: "unavailable", reason: "not_found" });

    mocks.getCasts.mockResolvedValue(
      new Map([
        [
          HASH,
          {
            status: "found",
            stale: false,
            cast: {
              hash: HASH,
              timestamp: "2026-11-28T04:05:00.000Z",
              text: "hi",
              author: { fid: 1, username: "u", displayName: "U", pfpUrl: null },
              embeds: [],
              channel: null,
            },
          },
        ],
      ]),
    );
    const found = await loadFeed("t", async () => ({ records: [record("1")], nextCursor: null }));
    expect(mocks.getCasts).toHaveBeenCalledWith([HASH]);
    expect(found.ok && found.value.cards[0].props.cast.state).toBe("found");
  });
});
