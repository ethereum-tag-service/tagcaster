// The slim tag page and the site tag page around 'No casts yet': an unused tag is a 404 on both (the slim page's
// not-found then decides on 'No casts yet' in the browser); an outage is never a 404 and never 'No casts yet'.

import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => {
  const NOT_FOUND = new Error("NEXT_HTTP_ERROR_FALLBACK;404");
  return {
    NOT_FOUND,
    notFound: vi.fn(() => {
      throw NOT_FOUND;
    }),
    loadSubgraph: vi.fn(),
    loadFeed: vi.fn(),
  };
});

vi.mock("next/navigation", () => ({ notFound: mocks.notFound, usePathname: () => "/mini/tag/base" }));
vi.mock("@/lib/view/load", () => ({ loadSubgraph: mocks.loadSubgraph, loadFeed: mocks.loadFeed }));
vi.mock("@/lib/subgraph", () => ({
  getTag: vi.fn(),
  getTagFeed: vi.fn(),
  getAllTags: vi.fn(),
  normalizeMachineName: (name: string) => {
    const n = name.trim().replace(/^#/, "").replace(/[A-Z]/g, (c) => c.toLowerCase());
    if (!n || n.length > 200) throw new Error("invalid_input");
    return n;
  },
}));

import SiteTagPage from "@/app/(site)/tag/[name]/page";
import MiniTagNotFound from "@/app/mini/tag/[name]/not-found";
import MiniTagPage from "@/app/mini/tag/[name]/page";
import { SUBGRAPH_ERROR_COPY } from "@/components/feed/Feed";
import { FollowButton } from "@/app/mini/FollowButton";
import { INFO_LABEL, MiniHead } from "@/app/mini/MiniShell";
import mini from "@/app/mini/mini.module.css";
import { NO_CASTS_COPY } from "@/app/mini/TagNotFound";
import { BackToFeed } from "@/components/site/BackToFeed";
import { MINI_LINKS } from "@/lib/view/link-scheme";

const props = (name: string, search: Record<string, string> = {}) => ({
  params: Promise.resolve({ name }),
  searchParams: Promise.resolve(search),
});

const BASE = { id: "1", machineName: "base", displayVersion: "Base", coin: null };

/** Every element in a server-rendered tree, without rendering async children. */
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement(node)) return [];
  const el = node as ReactElement<Record<string, unknown>>;
  return [el, ...elements(el.props.children as ReactNode)];
}

/** The page's async TagFeed, rendered to markup. */
async function feedMarkup(tree: ReactNode): Promise<string> {
  const feed = elements(tree).find((el) => "failed" in el.props);
  expect(feed).toBeDefined();
  const rendered = await (feed!.type as (p: unknown) => Promise<ReactNode>)(feed!.props);
  return renderToStaticMarkup(<>{rendered}</>);
}

beforeEach(() => {
  mocks.notFound.mockClear();
  mocks.loadSubgraph.mockReset();
  mocks.loadFeed.mockReset();
});

describe("slim tag page", () => {
  it("an unused tag is a 404 (the segment's not-found then decides on 'No casts yet')", async () => {
    mocks.loadSubgraph.mockResolvedValue({ ok: true, value: null });
    await expect(MiniTagPage(props("neverused"))).rejects.toBe(mocks.NOT_FOUND);
  });

  it("a subgraph outage is not a 404 and not 'No casts yet': the feed's error state", async () => {
    mocks.loadSubgraph.mockResolvedValue({ ok: false });
    const tree = await MiniTagPage(props("Base"));
    expect(mocks.notFound).not.toHaveBeenCalled();
    const html = await feedMarkup(tree);
    expect(html).toContain(SUBGRAPH_ERROR_COPY.replace("'", "&#x27;"));
    expect(html).not.toContain(NO_CASTS_COPY);
    expect(mocks.loadFeed).not.toHaveBeenCalled();
  });

  it("a used tag has the follow button, keyed by its machine name", async () => {
    mocks.loadSubgraph.mockResolvedValue({ ok: true, value: BASE });
    const tree = await MiniTagPage(props("BASE"));
    const button = elements(tree).find((el) => el.type === FollowButton);
    expect(button?.props.tag).toEqual({ display: "Base", machineName: "base" });
  });

  it("the back link reads '← Home' and goes to the mini home, on the page and on its not-found", async () => {
    mocks.loadSubgraph.mockResolvedValue({ ok: true, value: BASE });
    const back = (tree: ReactNode) => elements(tree).find((el) => el.type === BackToFeed);
    for (const tree of [await MiniTagPage(props("base")), MiniTagNotFound()]) {
      expect(back(tree)?.props).toMatchObject({ href: MINI_LINKS.home, label: "Home" });
    }
    expect(renderToStaticMarkup(<MiniTagNotFound />)).toContain(`href="${MINI_LINKS.home}">← Home</a>`);
  });

  it("the info button shares the back link's row, on the page and on its not-found (tagcaster-88r.42)", async () => {
    mocks.loadSubgraph.mockResolvedValue({ ok: true, value: BASE });
    for (const tree of [await MiniTagPage(props("base")), MiniTagNotFound()]) {
      const head = elements(tree).find((el) => el.type === MiniHead);
      expect(head).toBeDefined();
      expect(head!.props.info).toBeUndefined();
      expect(elements(head!.props.children as ReactNode).some((el) => el.type === BackToFeed)).toBe(true);
    }
    const html = renderToStaticMarkup(<MiniTagNotFound />);
    const info = /<a [^>]*aria-label="([^"]*)"[^>]*>/.exec(html);
    expect(info?.[1]).toBe(INFO_LABEL);
    expect(info?.[0]).toContain(`href="${MINI_LINKS.about}"`);
  });

  it("the feed's page buttons carry the mini app's type (tagcaster-88r.42)", async () => {
    mocks.loadSubgraph.mockResolvedValue({ ok: true, value: BASE });
    mocks.loadFeed.mockResolvedValue({ ok: true, value: { cards: [], nextCursor: null } });
    const tree = await MiniTagPage(props("base"));
    const tagFeed = elements(tree).find((el) => "failed" in el.props)!;
    const feed = (await (tagFeed.type as (p: unknown) => Promise<ReactElement<Record<string, unknown>>>)(tagFeed.props)).props;
    expect(feed.buttonClassName).toBe(mini.feedButton);
    expect(mini.feedButton).toBeTruthy();
  });

  it("the not-found page renders a busy state first, never 'No casts yet' before the follow list is read", () => {
    const html = renderToStaticMarkup(<MiniTagNotFound />);
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain(NO_CASTS_COPY);
  });
});

describe("site tag page", () => {
  it("an unused tag is still a 404", async () => {
    mocks.loadSubgraph.mockResolvedValue({ ok: true, value: null });
    await expect(SiteTagPage(props("neverused"))).rejects.toBe(mocks.NOT_FOUND);
  });

  it("has no follow button", async () => {
    mocks.loadSubgraph.mockResolvedValue({ ok: true, value: BASE });
    const tree = await SiteTagPage(props("base"));
    expect(elements(tree).some((el) => el.type === FollowButton)).toBe(false);
  });
});
