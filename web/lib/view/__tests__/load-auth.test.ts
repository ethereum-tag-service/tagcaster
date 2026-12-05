import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

// End to end through the real subgraph layer (load.test.ts mocks it): a
// gateway auth failure must reach the log without the API key.

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  unstable_cache: (fn: () => Promise<unknown>) => fn,
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/lib/casts", () => ({ getCasts: vi.fn() }));

import { getFeed } from "@/lib/subgraph";
import { loadSubgraph } from "@/lib/view/load";

const GATEWAY = "https://gateway.thegraph.com/api/deployments/id/QmVzYYJzDsEt9oBTLirapZrkYX5HY6SZZNtQ2xP5wik5UF";
const API_KEY = "LOADKEY0123456789";

let errorSpy: MockInstance<typeof console.error>;

beforeEach(() => {
  vi.stubEnv("SUBGRAPH_URL", GATEWAY);
  vi.stubEnv("SUBGRAPH_API_KEY", API_KEY);
  vi.stubEnv("TAGCASTER_CHANNEL_ADDRESS", "0xfbE66D895cE170f96AB0EB859D374F0B2EaAC322");
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  errorSpy.mockRestore();
});

describe("loadSubgraph with a gateway auth failure", () => {
  it.each([
    `auth error: API key ${API_KEY} is invalid`,
    `auth error: API key ${API_KEY.slice(0, 8)}… not found`,
    `Payment required for API key ${API_KEY}`,
  ])("returns { ok: false } and logs no key for %j", async (message) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ errors: [{ message }] }), { status: 200 })),
    );
    await expect(loadSubgraph("feed", () => getFeed())).resolves.toEqual({ ok: false });
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const logged = errorSpy.mock.calls.map((args) => args.map(String).join(" ")).join("\n");
    expect(logged).toContain("subgraph upstream_auth");
    expect(logged).not.toContain(API_KEY.slice(0, 8));
  });
});
