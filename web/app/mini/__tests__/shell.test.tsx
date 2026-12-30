// @vitest-environment happy-dom
//
// The mini app shell (tagcaster-88r.42): no app header, the info button on every screen but the info page, "← Home"
// back links, "See top tags" on "Page not found.", and the mini type scale kept out of the site.

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/mini/nothing/here",
  useRouter: () => ({ refresh: () => {} }),
  notFound: () => {
    throw new Error("NEXT_HTTP_ERROR_FALLBACK;404");
  },
}));

import MiniLayout from "@/app/mini/layout";
import MiniErrorPage from "@/app/mini/error";
import MiniNotFound from "@/app/mini/not-found";
import MiniAboutPage from "@/app/mini/about/page";
import MiniTagNotFound from "@/app/mini/tag/[name]/not-found";
import { FollowingHome, NO_FOLLOWS_TITLE } from "@/app/mini/FollowingHome";
import { INFO_LABEL, SEE_TOP_TAGS } from "@/app/mini/MiniShell";
import mini from "@/app/mini/mini.module.css";
import { TagNotFoundView } from "@/app/mini/TagNotFound";
import { TopTagFollow } from "@/app/mini/TopTagFollow";
import SiteAboutPage from "@/app/(site)/about/page";
import SiteNotFound from "@/app/(site)/not-found";
import { createMiniApiClient, createMiniAuthSource } from "@/lib/mini/api-client";
import type { FollowedTag, FollowingResponse } from "@/lib/mini/following";
import { MINI_LINKS } from "@/lib/view/link-scheme";

const webRoot = path.resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(path.join(webRoot, rel), "utf8");

/** The declarations of one rule (`.name { … }`) in a CSS file. */
function rule(css: string, selector: string): string {
  const match = new RegExp(`(^|\\n)${selector.replace(/\./g, "\\.")} \\{([^}]*)\\}`).exec(css);
  if (!match) throw new Error(`no rule ${selector}`);
  return match[2];
}

afterEach(() => {
  cleanup();
});

/** The visible info links on the page now (hidden panels excluded). */
const infoLinks = () => screen.queryAllByRole("link", { name: INFO_LABEL });

function expectOneInfoLink() {
  const links = infoLinks();
  expect(links).toHaveLength(1);
  expect(links[0].getAttribute("href")).toBe(MINI_LINKS.about);
  expect(links[0].getAttribute("aria-label")).toBe(INFO_LABEL);
  return links[0];
}

describe("mini layout", () => {
  it("has no app header: no nav, no wordmark, no links of its own; the page comes first", () => {
    const html = renderToStaticMarkup(
      <MiniLayout>
        <main id="main">page</main>
      </MiniLayout>,
    );
    expect(html).not.toContain("<nav");
    expect(html).not.toContain("<header");
    expect(html).not.toContain("href=");
    expect(html).not.toContain("Tagcaster");
    expect(html.startsWith('<main id="main">page</main>')).toBe(true);
  });
});

describe("the info button", () => {
  it("is a 48 px target: the .info rule is 48 by 48", () => {
    const info = rule(read("app/mini/mini.module.css"), ".info");
    expect(info).toMatch(/width: 48px;/);
    expect(info).toMatch(/height: 48px;/);
    expect(rule(read("app/mini/mini.module.css"), ".head")).toMatch(/min-height: 48px;/);
  });

  it("not-found, tag not-found and error: one info button, next to '← Home'", () => {
    for (const page of [<MiniNotFound key="nf" />, <MiniTagNotFound key="tnf" />, <MiniErrorPage key="err" error={new Error("x")} reset={() => {}} />]) {
      render(page);
      const info = expectOneInfoLink();
      const back = screen.getByRole("link", { name: "← Home" });
      expect(back.getAttribute("href")).toBe(MINI_LINKS.home);
      // Same row: the back link and the info button share a parent.
      expect(info.parentElement).toBe(back.parentElement);
      cleanup();
    }
  });

  it("is absent on the info page, which keeps its '← Home' row", () => {
    render(<MiniAboutPage />);
    expect(infoLinks()).toEqual([]);
    expect(screen.getByRole("link", { name: "← Home" }).getAttribute("href")).toBe(MINI_LINKS.home);
  });

  it("is not on the site", () => {
    for (const html of [renderToStaticMarkup(<SiteAboutPage />), renderToStaticMarkup(<SiteNotFound />)]) {
      expect(html).not.toContain(INFO_LABEL);
      expect(html).not.toContain(SEE_TOP_TAGS);
    }
  });
});

describe("back links and 'See top tags'", () => {
  it("no mini screen says '← Top tags'", () => {
    for (const page of [<MiniNotFound key="nf" />, <MiniTagNotFound key="tnf" />, <MiniErrorPage key="err" error={new Error("x")} reset={() => {}} />, <MiniAboutPage key="about" />]) {
      expect(renderToStaticMarkup(page)).not.toContain("← Top tags");
    }
  });

  it("'Page not found.' has a 'See top tags' button to the mini home, on the mini not-found and the tag not-found", async () => {
    render(<MiniNotFound />);
    expect(screen.getByRole("heading", { name: "Page not found." })).toBeTruthy();
    expect(screen.getByRole("link", { name: SEE_TOP_TAGS }).getAttribute("href")).toBe(MINI_LINKS.home);
    cleanup();

    // The tag not-found for a path that can't be a tag: the plain not-found at once.
    render(<MiniTagNotFound />);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Page not found." })).toBeTruthy());
    expect(screen.getByRole("link", { name: SEE_TOP_TAGS }).getAttribute("href")).toBe(MINI_LINKS.home);
    cleanup();

    const html = renderToStaticMarkup(<TagNotFoundView state={{ kind: "not_found" }} />);
    expect(html).toContain(`href="${MINI_LINKS.home}"`);
    expect(html).toContain(`>${SEE_TOP_TAGS}</a>`);
  });

  it("'No casts yet' and the checking state have no 'See top tags'", () => {
    const view = { kind: "ready", followed: true, pending: false, message: null, display: "base" } as const;
    const noCasts = renderToStaticMarkup(<TagNotFoundView state={{ kind: "no_casts", tag: { display: "base", machineName: "base" }, view }} />);
    expect(noCasts).not.toContain(SEE_TOP_TAGS);
    expect(renderToStaticMarkup(<TagNotFoundView state={{ kind: "checking" }} />)).not.toContain(SEE_TOP_TAGS);
  });
});

// ---------------------------------------------------------------------------
// The home in each state.

const BASE: FollowedTag = { tag: "base", display: "Base" };
const TOP_LIST = (
  <ol data-testid="top-list">
    <li>
      <a href={MINI_LINKS.tagHref("base")}>#Base</a>
      <TopTagFollow tag={{ display: "Base", machineName: "base" }} />
    </li>
  </ol>
);

/** A client that answers GET /api/following with `follows` and an empty feed; writes wait for `writes[i].respond`. */
function fakeClient(follows: FollowedTag[] | "outside" | "never") {
  const writes: { respond: (status: number, body: unknown) => void }[] = [];
  const auth = createMiniAuthSource();
  auth.set(follows === "outside" ? null : { getToken: () => Promise.resolve({ token: "t" }) });
  const client = createMiniApiClient({
    auth,
    fetch: (p, init) =>
      new Promise<Response>((resolve) => {
        if (follows === "never") return;
        const respond = (status: number, body: unknown) => resolve(new Response(JSON.stringify(body), { status }));
        if ((init.method ?? "GET") !== "GET") {
          writes.push({ respond });
          return;
        }
        const list = follows === "outside" ? [] : follows;
        const body: FollowingResponse = { follows: list, count: list.length, limit: 100, tag: null, feed: { cards: [], nextCursor: null, hiddenDeleted: 0 } };
        respond(200, body);
      }),
  });
  return { client, writes };
}

describe("the home's info button", () => {
  it("checking: alone in the first row", async () => {
    const auth = createMiniAuthSource();
    const client = createMiniApiClient({ auth, fetch: () => new Promise<Response>(() => {}) });
    render(<FollowingHome topTags={TOP_LIST} client={client} />);
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.queryByRole("tab")).toBeNull();
    expectOneInfoLink();
  });

  it("outside Farcaster: next to the 'Top tags' title", async () => {
    render(<FollowingHome topTags={TOP_LIST} client={fakeClient("outside").client} />);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Top tags" }).closest("[hidden]")).toBeNull());
    const info = expectOneInfoLink();
    expect(info.parentElement).toBe(screen.getByRole("heading", { name: "Top tags" }).parentElement);
  });

  it("no follows: next to 'Follow a tag'; after a first follow it moves to the tabs row, the title stays under the tabs", async () => {
    const { client, writes } = fakeClient([]);
    render(<FollowingHome topTags={TOP_LIST} client={client} />);
    await waitFor(() => expect(screen.getByRole("heading", { name: NO_FOLLOWS_TITLE })).toBeTruthy());
    expect(expectOneInfoLink().parentElement).toBe(screen.getByRole("heading", { name: NO_FOLLOWS_TITLE }).parentElement);

    fireEvent.click(screen.getByRole("button", { name: "Follow #Base" }));
    expect(screen.getByRole("tablist")).toBeTruthy();
    expect(screen.getByRole("heading", { name: NO_FOLLOWS_TITLE })).toBeTruthy();
    expect(expectOneInfoLink().parentElement).toBe(screen.getByRole("tablist").parentElement);
    await waitFor(() => expect(writes).toHaveLength(1));
    await act(async () => writes[0].respond(201, { follow: { tag: "base", display: "Base" }, added: true, firstFollow: true }));
    expect(expectOneInfoLink().parentElement).toBe(screen.getByRole("tablist").parentElement);
  });

  it("with follows: in the tabs row, on both tabs", async () => {
    render(<FollowingHome topTags={TOP_LIST} client={fakeClient([BASE]).client} />);
    await waitFor(() => expect(screen.getByRole("tablist")).toBeTruthy());
    const row = screen.getByRole("tablist").parentElement as HTMLElement;
    expect(within(row).getByRole("link", { name: INFO_LABEL })).toBe(expectOneInfoLink());
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    expect(within(row).getByRole("link", { name: INFO_LABEL })).toBe(expectOneInfoLink());
  });
});

// ---------------------------------------------------------------------------
// The mini type scale stays in the mini app.

/** Every .css file under web/, without node_modules and .next. */
function cssFiles(dir = webRoot): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name === ".next" || name.startsWith(".")) return [];
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return cssFiles(full);
    return name.endsWith(".css") ? [full] : [];
  });
}

describe("mini type scale", () => {
  const VARS = ["--tc-card-font-size", "--tc-card-meta-size", "--tc-button-height"];

  it("the mini app's <main> sets body 16 px and the shared variables", () => {
    const main = rule(read("app/mini/mini.module.css"), ".main");
    expect(main).toMatch(/font-size: 16px;/);
    expect(main).toMatch(/--tc-card-font-size: 16px;/);
    expect(main).toMatch(/--tc-card-meta-size: 14px;/);
    expect(main).toMatch(/--tc-button-height: 48px;/);
  });

  it("only app/mini sets them; the shared cast card and feed fall back to the site's sizes", () => {
    for (const file of cssFiles()) {
      const rel = path.relative(webRoot, file);
      for (const v of VARS) {
        if (new RegExp(`${v}\\s*:`).test(readFileSync(file, "utf8"))) expect(rel, `${v} in ${rel}`).toMatch(/^app\/mini\//);
      }
    }
    const card = read("components/cast-card/CastCard.module.css");
    expect(rule(card, ".card")).toMatch(/font-size: var\(--tc-card-font-size, 15px\);/);
    expect(rule(card, ".footer")).toMatch(/font-size: var\(--tc-card-meta-size, 13px\);/);
    expect(rule(card, ".previewSite")).toMatch(/font-size: var\(--tc-card-meta-size, 12px\);/);
    expect(rule(card, ".quoteLink")).toMatch(/font-size: var\(--tc-card-meta-size, 13px\);/);
    expect(rule(read("components/feed/Feed.module.css"), ".button")).toMatch(/min-height: var\(--tc-button-height, 44px\);/);
  });

  it("the home's timeline buttons and the tag page's feed buttons use the mini type: Inter 16 px, weight 600", async () => {
    const rule16 = rule(read("app/mini/mini.module.css"), ".main .feedButton");
    expect(rule16).toMatch(/font-family: inherit;/);
    expect(rule16).toMatch(/font-size: 16px;/);
    expect(rule16).toMatch(/font-weight: 600;/);
    expect(mini.feedButton).toBeTruthy();
    // Followed tags, no casts: "See top tags".
    render(<FollowingHome topTags={TOP_LIST} client={fakeClient([BASE]).client} />);
    const button = await screen.findByRole("button", { name: SEE_TOP_TAGS });
    expect(button.className.split(" ")).toContain(mini.feedButton);
    // Feed's default stays as it was: the class is added on the mini side only.
    expect(rule(read("components/feed/Feed.module.css"), ".button")).toMatch(/font-weight: 500;/);
    expect(read("components/feed/Feed.module.css")).not.toMatch(/font-size: 16px|font-weight: 600/);
  });

  it("the tag page's follow button is full width and 48 px", () => {
    const button = rule(read("app/mini/follow.module.css"), ".button");
    expect(button).toMatch(/width: 100%;/);
    expect(button).toMatch(/min-height: 48px;/);
  });
});
