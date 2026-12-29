// No site page links to /mini.
//
// GA receives nothing from /mini only because gaConfigScript (lib/site.ts) checks location.pathname once, when the
// page loads. After a client-side (soft) navigation from a site page to /mini, gtag stays configured, and GA's
// enhanced measurement sends a history page view with the full /mini URL, query string included. So a site page must
// never soft-navigate to /mini. If a site link to the mini app is ever wanted, make it a plain <a> (a full page load,
// so gaConfigScript runs again on /mini), never next/link or router.push, and allow that one file here.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isMiniPath } from "@/lib/site";
import { NAV } from "@/lib/view/nav";
import { SITE_LINKS } from "@/lib/view/link-scheme";
import { searchRedirectPath } from "@/lib/view/search";

const WEB = path.resolve(__dirname, "../..");

/** An href as the pathname a site page would navigate to (resolved against a nested site page). */
const target = (href: string) => new URL(href, "https://tagcaster.app/tag/farcaster").pathname;

const TRICKY = ["mini", "Mini", "..", "../mini", "%2e%2e/mini", "/mini", "mini/about", "#mini", "?mini"];

describe("site link scheme", () => {
  it("SITE_LINKS never produces a /mini href", () => {
    const hrefs = [
      SITE_LINKS.home,
      SITE_LINKS.about,
      // Tag names are free text; tagger values are onchain addresses (hex), so only an address is tried.
      ...TRICKY.map(SITE_LINKS.tagHref),
      SITE_LINKS.taggerHref("0xc77d66286d8832112225de79717fbaac4727a901"),
    ];
    for (const href of hrefs) expect(isMiniPath(target(href)), href).toBe(false);
  });

  it("the site nav and the search redirect never lead to /mini", () => {
    for (const { href } of NAV) expect(isMiniPath(target(href)), href).toBe(false);
    for (const q of [...TRICKY, "#mini", "", null]) {
      const href = searchRedirectPath(q);
      expect(isMiniPath(target(href)), String(q)).toBe(false);
    }
  });
});

/** Site page sources: the (site) route group, the root layout and not-found, the shared components, site lib code. */
function siteSources(): string[] {
  const under = (dir: string) =>
    readdirSync(path.join(WEB, dir), { recursive: true, encoding: "utf8" })
      .filter((f) => /\.(ts|tsx)$/.test(f) && !f.split(path.sep).includes("__tests__"))
      .map((f) => path.join(dir, f));
  return [
    ...under("app/(site)"),
    ...under("components"),
    "app/layout.tsx",
    "app/not-found.tsx",
    "lib/view/nav.ts",
    "lib/view/search.ts",
    "lib/hashtags.ts",
  ];
}

/** Source without comment lines (lines starting with //, /*, or *), which may name /mini paths in prose. */
function code(file: string): string {
  return readFileSync(path.join(WEB, file), "utf8")
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line))
    .join("\n");
}

describe("site sources", () => {
  it("cover the files that render site links", () => {
    const files = siteSources();
    for (const f of ["app/(site)/page.tsx", "app/(site)/tags/page.tsx", "components/site/HeaderNav.tsx", "components/cast-card/CastCard.tsx"]) {
      expect(files).toContain(f);
    }
  });

  it("use neither the mini app's link scheme nor a /mini path", () => {
    for (const file of siteSources()) {
      const src = code(file);
      expect(src, file).not.toMatch(/\b(MINI_LINKS|MINI_BASE|miniTagHref)\b/);
      expect(src, file).not.toMatch(/@\/app\/mini/);
      // A /mini path in a string or template literal, relative or absolute.
      expect(src, file).not.toMatch(/\/mini(?=[/"'`?#]|$)/m);
    }
  });
});
