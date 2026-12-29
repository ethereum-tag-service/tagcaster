import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const pathname = vi.hoisted(() => ({ current: "/" as string | null }));
vi.mock("next/navigation", () => ({ usePathname: () => pathname.current }));

import { Analytics } from "@vercel/analytics/next";
import { analyticsRouteProps, SiteAnalytics } from "@/components/site/SiteAnalytics";
import { vercelBeforeSend } from "@/lib/site";

/** The element SiteAnalytics renders on `at`. */
function rendered(at: string | null) {
  pathname.current = at;
  return SiteAnalytics() as { type: unknown; props: Record<string, unknown> };
}

afterEach(() => {
  pathname.current = "/";
});

describe("SiteAnalytics route", () => {
  it("pins the route to the pathname on mini app pages, so query keys never reach dp", () => {
    for (const p of ["/mini", "/mini/about", "/mini/tag/farcaster"]) {
      const el = rendered(p);
      expect(el.type).toBe(Analytics);
      expect(el.props).toEqual({ beforeSend: vercelBeforeSend, route: p });
    }
  });

  it("leaves site pages to @vercel/analytics/next's own route, as before", () => {
    for (const p of ["/", "/about", "/tag/farcaster", "/tagger/0xabc", "/minis", "/tag/mini", null]) {
      const el = rendered(p);
      expect(el.type).toBe(Analytics);
      expect(el.props).toEqual({ beforeSend: vercelBeforeSend });
      expect(analyticsRouteProps(p)).toEqual({});
    }
  });

  it("the installed @vercel/analytics/next spreads props after its computed route, so the pinned route wins", () => {
    // `route` is not in the public Props: if an upgrade moves the spread before `route`, the pin silently stops
    // working. Both builds (import and require) are checked.
    const require = createRequire(import.meta.url);
    const cjs = require.resolve("@vercel/analytics/next");
    const files = [cjs, path.join(path.dirname(cjs), "index.mjs")];
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      const start = src.indexOf("function AnalyticsComponent(props)");
      expect(start, file).toBeGreaterThanOrEqual(0);
      const component = src.slice(start);
      const body = component.slice(0, component.indexOf("\n}\n"));
      expect(body, file).toMatch(/const \{ route, path \} = useRoute\(\);/);
      expect(body, file).toMatch(/\{\s*path,\s*route,\s*\.\.\.props,/);
    }
  });
});
