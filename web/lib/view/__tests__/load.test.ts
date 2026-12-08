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

vi.mock("@/lib/subgraph", () => ({ SubgraphError: mocks.SubgraphError }));
vi.mock("@/lib/casts", () => ({ getCasts: mocks.getCasts }));
vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));

import { loadFeed, loadSubgraph } from "@/lib/view/load";

const HASH = "0xa90336e7c1a4e7dd475e1580eedcfb981f5865d1";

function record(id: string, castHash: string | null = HASH): ViewRecord {
  return {
    id,
    txHash: "0x4f75572df39928cb7cf80a7072ca325ebc054f000937c8acaff66d1607c133f1",
    timestamp: 1795838700,
    castHash,
    tagger: "0xc77d66286d8832112225de79717fbaac4727a901",
    tags: [{ id: "16", machineName: "farcaster", display: "#Farcaster" }],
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
      nextCursor: "abc",
    }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.cards.map((c) => c.key)).toEqual(["2"]);
    expect(result.value.cards[0].props.cast).toEqual({ state: "unavailable", reason: "fetch_failed" });
    expect(result.value.hiddenDeleted).toBe(2);
    expect(result.value.nextCursor).toBe("abc");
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
