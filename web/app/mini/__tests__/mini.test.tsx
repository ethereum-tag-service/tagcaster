import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import MiniLayout, { metadata as layoutMetadata } from "@/app/mini/layout";
import { metadata as aboutMetadata } from "@/app/mini/about/page";
import { metadata as homeMetadata } from "@/app/mini/page";
import { generateMetadata as tagMetadata } from "@/app/mini/tag/[name]/page";
import { metadata as siteAboutMetadata } from "@/app/(site)/about/page";
import { miniPageMetadata, pageMetadata } from "@/lib/site-metadata";

const tagProps = (name: string) => ({ params: Promise.resolve({ name }), searchParams: Promise.resolve({}) });

describe("mini app metadata", () => {
  it("is noindex in the layout, for pages without their own (not-found, error)", () => {
    expect(layoutMetadata.robots).toEqual({ index: false });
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
