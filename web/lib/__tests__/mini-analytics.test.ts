import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { GA_MEASUREMENT_ID, gaConfigScript, isMiniPath, MINI_BASE, vercelBeforeSend } from "@/lib/site";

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

describe("vercelBeforeSend", () => {
  const open = (data: unknown, url = "https://tagcaster.app/mini/tag/farcaster?cursor=abc&fid=977233#top") => ({
    type: "event" as const,
    url,
    payload: { name: "miniapp_open", data },
  });

  it("passes site events through unchanged", () => {
    const pageview = { type: "pageview" as const, url: "https://tagcaster.app/tag/farcaster?cursor=abc" };
    expect(vercelBeforeSend(pageview)).toBe(pageview);
    const event = { type: "event" as const, url: "https://tagcaster.app/about", payload: { name: "x", data: { a: 1 } } };
    expect(vercelBeforeSend(event)).toBe(event);
  });

  it("drops mini app page views, and events whose URL does not parse", () => {
    expect(vercelBeforeSend({ type: "pageview", url: "https://tagcaster.app/mini/tag/farcaster?cursor=abc" })).toBeNull();
    expect(vercelBeforeSend({ type: "pageview", url: "https://tagcaster.app/mini" })).toBeNull();
    expect(vercelBeforeSend({ type: "pageview", url: "not a url" })).toBeNull();
    expect(vercelBeforeSend(open({ surface: "web", entry: "web" }, "not a url"))).toBeNull();
  });

  it("lets miniapp_open through with the query and fragment removed and only the two fields", () => {
    expect(vercelBeforeSend(open({ entry: "cast_embed", surface: "farcaster" }))).toEqual({
      type: "event",
      url: "https://tagcaster.app/mini/tag/farcaster",
      payload: { name: "miniapp_open", data: { surface: "farcaster", entry: "cast_embed" } },
    });
  });

  it("drops any other mini app event, or miniapp_open with other fields or values", () => {
    for (const event of [
      open({ surface: "farcaster", entry: "launcher", fid: 977233 }),
      open({ surface: "farcaster", entry: "launcher", username: "alice" }),
      open({ surface: "farcaster", entry: "alice" }),
      open(undefined),
      { type: "event" as const, url: "https://tagcaster.app/mini", payload: { name: "other", data: { surface: "web", entry: "web" } } },
      { type: "event" as const, url: "https://tagcaster.app/mini" },
    ]) {
      expect(vercelBeforeSend(event)).toBeNull();
    }
  });
});
