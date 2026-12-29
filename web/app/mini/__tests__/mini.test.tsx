import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import MiniLayout, { metadata as layoutMetadata } from "@/app/mini/layout";
import { MiniAppSdk } from "@/app/mini/MiniAppSdk";
import MiniAboutPage, { metadata as aboutMetadata } from "@/app/mini/about/page";
import { metadata as homeMetadata } from "@/app/mini/page";
import { generateMetadata as tagMetadata } from "@/app/mini/tag/[name]/page";
import SiteAboutPage, { metadata as siteAboutMetadata } from "@/app/(site)/about/page";
import { miniPageMetadata, pageMetadata } from "@/lib/site-metadata";

const tagProps = (name: string) => ({ params: Promise.resolve({ name }), searchParams: Promise.resolve({}) });

describe("mini app metadata", () => {
  it("is noindex in the layout, for pages without their own (not-found, error)", () => {
    expect(layoutMetadata.robots).toEqual({ index: false });
  });

  it("layout (not-found, error): no canonical and no og:url, instead of the root's '/'", () => {
    expect(layoutMetadata.alternates).toEqual({ canonical: null });
    expect(layoutMetadata.openGraph).toBeDefined();
    expect(layoutMetadata.openGraph).not.toHaveProperty("url");
    expect(layoutMetadata.openGraph).toEqual({ ...pageMetadata("Tagcaster", "/").openGraph, url: undefined });
  });

  it("miniPageMetadata is pageMetadata for the site page, plus noindex", () => {
    const mini = miniPageMetadata("About", "/about");
    const { robots, ...rest } = mini;
    expect(robots).toEqual({ index: false });
    expect(rest).toEqual(pageMetadata("About", "/about"));
    // Site pages carry no robots field: they stay indexable.
    expect(pageMetadata("About", "/about").robots).toBeUndefined();
    expect(siteAboutMetadata.robots).toBeUndefined();
  });

  it("home: noindex, canonical to the site home, no title suffix", () => {
    expect(homeMetadata.robots).toEqual({ index: false });
    expect(homeMetadata.alternates?.canonical).toBe("/");
    expect(homeMetadata.title).toEqual({ absolute: "Tagcaster" });
  });

  it("about: noindex, canonical to the site's /about, same description", () => {
    expect(aboutMetadata.robots).toEqual({ index: false });
    expect(aboutMetadata.alternates?.canonical).toBe("/about");
    expect(aboutMetadata.description).toBe(siteAboutMetadata.description);
  });

  it("tag: noindex, canonical and preview image of the site tag page", async () => {
    const meta = await tagMetadata(tagProps("Farcaster"));
    expect(meta.robots).toEqual({ index: false });
    expect(meta.alternates?.canonical).toBe("/tag/farcaster");
    expect(meta.openGraph?.url).toBe("/tag/farcaster");
    expect(JSON.stringify(meta.openGraph?.images)).toContain("/tag/farcaster/og");
    expect(meta.title).toBe("#Farcaster");
  });
});

describe("about text", () => {
  it("the mini app's about names its one open event; the site's is unchanged", () => {
    const mini = renderToStaticMarkup(<MiniAboutPage />);
    expect(mini).toContain("send no page views");
    expect(mini).toContain("it sends Vercel Web Analytics one event: whether it opened in Farcaster or a web browser");
    expect(mini).toContain("It sends nothing about your Farcaster account.");
    expect(mini).not.toContain("Google Analytics");
    const site = renderToStaticMarkup(<SiteAboutPage />);
    expect(site).toContain("This site uses Google Analytics and Vercel Web Analytics");
  });
});

describe("mini app layout analytics switch", () => {
  /** The `analytics` prop the layout gives MiniAppSdk. */
  function sdkAnalyticsProp(): unknown {
    const tree = MiniLayout({ children: null }) as { props: { children: { type: unknown; props: Record<string, unknown> }[] } };
    const sdk = tree.props.children.find((child) => child?.type === MiniAppSdk);
    return sdk?.props.analytics;
  }

  it("sends the open event on production only; previews and local runs send nothing", () => {
    for (const [env, expected] of [
      ["production", true],
      ["preview", false],
      ["development", false],
      [undefined, false],
    ] as const) {
      vi.stubEnv("VERCEL_ENV", env);
      expect(sdkAnalyticsProp()).toBe(expected);
    }
    vi.unstubAllEnvs();
  });
});

describe("mini app layout", () => {
  it("has no site header or search, only links to the slim home and about", () => {
    const html = renderToStaticMarkup(
      <MiniLayout>
        <main id="main">page</main>
      </MiniLayout>,
    );
    expect(html).not.toContain("<header");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<input");
    const links = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    expect(links).toEqual(["/mini", "/mini/about"]);
  });
});
