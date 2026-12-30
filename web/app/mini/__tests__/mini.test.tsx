import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
// The home's tag list reads the subgraph; the home test only needs to see where it goes.
vi.mock("@/app/mini/TopTags", () => ({ TopTags: () => <p data-testid="tag-list">tag list</p> }));

import MiniLayout, { metadata as layoutMetadata } from "@/app/mini/layout";
import { MiniAppSdk } from "@/app/mini/MiniAppSdk";
import MiniAboutPage, { metadata as aboutMetadata } from "@/app/mini/about/page";
import MiniHome, { metadata as homeMetadata } from "@/app/mini/page";
import { generateMetadata as tagMetadata } from "@/app/mini/tag/[name]/page";
import SiteAboutPage, { metadata as siteAboutMetadata } from "@/app/(site)/about/page";
import { AboutArticle } from "@/components/site/AboutArticle";
import { ETS_URL, FARCASTER_FEEDBACK_URL, REPO_URL } from "@/lib/site";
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

  it("home: the tag list, and no link out to the site's feed (tagcaster-88r.45)", () => {
    const html = renderToStaticMarkup(<MiniHome />);
    expect(html).toContain('data-testid="tag-list"');
    expect(html).not.toContain("Full feed");
    expect(html).not.toMatch(/href="https?:\/\/[^"]*tagcaster\.app/);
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
    expect(JSON.stringify(meta.openGraph?.images)).toContain("/tag/farcaster/og?v=2");
    expect(meta.title).toBe("#Farcaster");
  });
});

describe("about text", () => {
  /** The page's visible text, in order: tags dropped, screen-reader-only notes dropped, entities decoded. */
  function textOf(html: string): string {
    return html
      .replace(/<span class="sr-only">[^<]*<\/span>/g, "")
      .replace(/<[^>]+>/g, "\n")
      .replace(/&#x27;/g, "'")
      .replace(/&amp;/g, "&")
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean)
      .join(" | ");
  }

  /** The text of one <section> by its h2 id (or the whole page). */
  function sectionText(html: string, id: string): string {
    const match = new RegExp(`<section[^>]*aria-labelledby="${id}"[^>]*>(.*?)</section>`).exec(html);
    if (!match) throw new Error(`no section ${id}`);
    return textOf(match[1]);
  }

  const STEPS =
    "1 | Cast with a hashtag | Just write it, like you always have. | 2 | We put it onchain, credited to you | It's free, " +
    "and there's nothing to sign. | 3 | The tag's followers see your cast | Even if they don't follow you.";
  const WHY =
    "Why onchain? | So your hashtags aren't locked inside one app. They're public records that anyone can build on, " +
    "made with the | Ethereum Tag Service | ↗ | .";
  const STORES =
    "Your follows are private. To show you their casts, Tagcaster stores your Farcaster ID, the tags you follow, and " +
    "when you first followed one. On the web, it also keeps you signed in for 30 days.";
  const PUBLIC_TAGS =
    "Tags on casts are public. Delete a cast and we stop showing it, but its record and a short excerpt stay onchain.";

  it("the mini app's info page: the approved copy, in order, with the delete button after the first data paragraph", () => {
    const html = renderToStaticMarkup(<MiniAboutPage />);
    const article = /<article[^>]*>(.*)<\/article>/.exec(html)![1];
    expect(textOf(article)).toBe(
      [
        "Follow hashtags on Farcaster.",
        "Pick a tag, and its casts come to you, whoever wrote them.",
        "Find a tag to follow",
        "Your hashtags work too",
        STEPS,
        WHY,
        "Your data",
        `${STORES} Delete it here any time.`,
        // Server render: the control starts disabled until the client knows it is inside Farcaster.
        "Unfollow all and delete my data",
        PUBLIC_TAGS,
        "We count how often the app is opened, and from where. That count carries nothing about your Farcaster account.",
        "Ideas? Bugs? | Cast to @tagcaster | ↗",
        "Source code | ↗",
      ].join(" | "),
    );
    // The back link reads "← Home" and goes to the mini app's home.
    expect(html).toMatch(/<a class="[^"]*" href="\/mini">← Home<\/a>/);
    expect(html).not.toContain("← Top tags");
    // "Find a tag to follow" opens the home on its Top tags tab (tagcaster-88r.42).
    expect(html).toMatch(/<a class="[^"]*" href="\/mini\?tab=top">Find a tag to follow<\/a>/);
    expect(html).toMatch(/Delete it here any time\.<\/p><div[^>]*><button[^>]*disabled=""[^>]*>Unfollow all and delete my data<\/button>/);
    expect(html).toContain('role="status"');
  });

  it("the site's about: the same copy with the site's data and analytics lines, and no button while MINIAPP_URL is null", () => {
    const html = renderToStaticMarkup(<SiteAboutPage />);
    const article = /<article[^>]*>(.*)<\/article>/.exec(html)![1];
    expect(textOf(article)).toBe(
      [
        "Follow hashtags on Farcaster.",
        "Pick a tag, and its casts come to you, whoever wrote them.",
        "Your hashtags work too",
        STEPS,
        WHY,
        "Your data",
        `${STORES} Delete it any time from the info page in the mini app.`,
        PUBLIC_TAGS,
        "This site uses Google Analytics, which sets cookies, and Vercel Web Analytics, which doesn't.",
        "Ideas? Bugs? | Cast to @tagcaster | ↗",
        "Source code | ↗",
      ].join(" | "),
    );
    expect(html).not.toContain("<button");
    expect(html).not.toContain("Open in Farcaster");
  });

  it("the site's 'Open in Farcaster' opens the Universal Link in a new tab when MINIAPP_URL is set", () => {
    const url = "https://farcaster.xyz/miniapps/abc123/tagcaster";
    const html = renderToStaticMarkup(<AboutArticle miniAppUrl={url} />);
    expect(html).toMatch(
      new RegExp(`<a href="${url}" class="[^"]+" target="_blank" rel="noopener noreferrer">Open in Farcaster<span aria-hidden="true"> ↗</span>`),
    );
    expect(textOf(html)).toContain("whoever wrote them. | Open in Farcaster | ↗ | Your hashtags work too");
    expect(renderToStaticMarkup(<AboutArticle miniAppUrl={null} />)).not.toContain("Open in Farcaster");
  });

  it("links reuse the site's URLs; the cut sections are gone", () => {
    for (const html of [renderToStaticMarkup(<MiniAboutPage />), renderToStaticMarkup(<SiteAboutPage />)]) {
      expect(html).toContain(`href="${ETS_URL}"`);
      expect(html).toContain(`href="${FARCASTER_FEEDBACK_URL.replace(/&/g, "&amp;")}"`);
      expect(html).toContain(`href="${REPO_URL}"`);
      for (const cut of ["Where the data comes from", "Channel", "channel", "faucet", "Base Sepolia ETH", "issues/new", "mailto:", 'id="feedback"', ">Links<"]) {
        expect(html, cut).not.toContain(cut);
      }
    }
    expect(sectionText(renderToStaticMarkup(<SiteAboutPage />), "your-data")).not.toContain("Delete it here");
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
  it("has no site header or search, and no app header: no links of its own (tagcaster-88r.42)", () => {
    const html = renderToStaticMarkup(
      <MiniLayout>
        <main id="main">page</main>
      </MiniLayout>,
    );
    expect(html).not.toContain("<header");
    expect(html).not.toContain("<nav");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<input");
    const links = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    expect(links).toEqual([]);
  });
});
