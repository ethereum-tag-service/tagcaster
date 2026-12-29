import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { dropMiniAppEvents, GA_MEASUREMENT_ID, gaConfigScript, isMiniPath, MINI_BASE } from "@/lib/site";

describe("isMiniPath", () => {
  it("matches /mini and everything under it", () => {
    expect(MINI_BASE).toBe("/mini");
    for (const p of ["/mini", "/mini/", "/mini/about", "/mini/tag/farcaster"]) expect(isMiniPath(p)).toBe(true);
  });

  it("does not match site paths", () => {
    for (const p of ["/", "/about", "/tag/mini", "/tags", "/minis", "/miniapp", "/tagger/0xabc"]) {
      expect(isMiniPath(p)).toBe(false);
    }
  });
});

/** Runs the inline GA snippet at a path and returns what it pushed to dataLayer. */
function runGa(pathname: string): unknown[][] {
  const context: Record<string, unknown> = { location: { pathname } };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(gaConfigScript(), context);
  return (context.dataLayer as ArrayLike<unknown>[]).map((args) => Array.from(args));
}

describe("gaConfigScript", () => {
  it("configures the page view on site pages, as before", () => {
    for (const p of ["/", "/about", "/tag/farcaster"]) {
      const pushed = runGa(p);
      expect(pushed.map((args) => args[0])).toEqual(["js", "config"]);
      expect(pushed[1]).toEqual(["config", GA_MEASUREMENT_ID]);
    }
  });

  it("sends nothing on mini app pages", () => {
    for (const p of ["/mini", "/mini/about", "/mini/tag/farcaster"]) expect(runGa(p)).toEqual([]);
  });
});

describe("dropMiniAppEvents", () => {
  it("passes site events through unchanged", () => {
    const event = { type: "pageview" as const, url: "https://tagcaster.app/tag/farcaster?cursor=abc" };
    expect(dropMiniAppEvents(event)).toBe(event);
  });

  it("drops mini app events, and events whose URL does not parse", () => {
    expect(dropMiniAppEvents({ type: "pageview", url: "https://tagcaster.app/mini/tag/farcaster?cursor=abc" })).toBeNull();
    expect(dropMiniAppEvents({ type: "pageview", url: "https://tagcaster.app/mini" })).toBeNull();
    expect(dropMiniAppEvents({ type: "pageview", url: "not a url" })).toBeNull();
  });
});
