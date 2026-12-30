// @vitest-environment happy-dom
//
// The mini app shell (tagcaster-88r.42): no app header, the info button on every screen but the info page, "← Home"
// back links, "See top tags" on "Page not found.", and the mini type scale kept out of the site.

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
import { FollowingHome, NO_FOLLOWS_TITLE, OUTSIDE_COPY } from "@/app/mini/FollowingHome";
import { INFO_LABEL, SEE_TOP_TAGS } from "@/app/mini/MiniShell";
import following from "@/app/mini/following.module.css";
import mini from "@/app/mini/mini.module.css";
import { TagNotFoundView } from "@/app/mini/TagNotFound";
import { TopTagFollow } from "@/app/mini/TopTagFollow";
import SiteAboutPage from "@/app/(site)/about/page";
import SiteNotFound from "@/app/(site)/not-found";
import { createMiniApiClient, createMiniAuthSource } from "@/lib/mini/api-client";
import type { FollowedTag, FollowingResponse } from "@/lib/mini/following";
import { homeTabParam, MINI_LINKS } from "@/lib/view/link-scheme";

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
  // The home keeps its place (tab) in history.state; one window serves every test.
  window.history.replaceState(null, "", "/");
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

  it("'Page not found.' has a 'See top tags' button to the home's Top tags tab, on the mini not-found and the tag not-found", async () => {
    expect(MINI_LINKS.topTags).toBe("/mini?tab=top");
    render(<MiniNotFound />);
    expect(screen.getByRole("heading", { name: "Page not found." })).toBeTruthy();
    expect(screen.getByRole("link", { name: SEE_TOP_TAGS }).getAttribute("href")).toBe(MINI_LINKS.topTags);
    // "← Home" stays the plain home.
    expect(screen.getByRole("link", { name: "← Home" }).getAttribute("href")).toBe("/mini");
    cleanup();

    // The tag not-found for a path that can't be a tag: the plain not-found at once.
    render(<MiniTagNotFound />);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Page not found." })).toBeTruthy());
    expect(screen.getByRole("link", { name: SEE_TOP_TAGS }).getAttribute("href")).toBe(MINI_LINKS.topTags);
    cleanup();

    const html = renderToStaticMarkup(<TagNotFoundView state={{ kind: "not_found" }} />);
    expect(html).toContain(`href="${MINI_LINKS.topTags}"`);
    expect(html).toContain(`>${SEE_TOP_TAGS}</a>`);
  });

  it("the info page's 'Find a tag to follow' opens the Top tags tab; its '← Home' is the plain home", () => {
    render(<MiniAboutPage />);
    expect(screen.getByRole("link", { name: "Find a tag to follow" }).getAttribute("href")).toBe(MINI_LINKS.topTags);
    expect(screen.getByRole("link", { name: "← Home" }).getAttribute("href")).toBe("/mini");
  });

  it("homeTabParam: only ?tab=top asks for Top tags", () => {
    expect(homeTabParam("?tab=top")).toBe("top");
    expect(homeTabParam("?x=1&tab=top")).toBe("top");
    for (const search of ["", "?tab=following", "?tab=TOP", "?tab=", "?tab=top%20", "?other=top"]) expect(homeTabParam(search), search).toBeNull();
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

/**
 * A client that answers GET /api/following with `follows` and an empty feed; writes wait for `writes[i].respond`.
 * The SDK decides (inside or outside Farcaster) at once, or when the test calls `decide()` (`deferred`).
 */
function fakeClient(follows: FollowedTag[] | "outside", { deferred = false } = {}) {
  const writes: { respond: (status: number, body: unknown) => void }[] = [];
  const auth = createMiniAuthSource();
  const decide = () => auth.set(follows === "outside" ? null : { getToken: () => Promise.resolve({ token: "t" }) });
  if (!deferred) decide();
  const client = createMiniApiClient({
    auth,
    fetch: (p, init) =>
      new Promise<Response>((resolve) => {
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
  return { client, writes, decide };
}

describe("the home's info button: one element for every state", () => {
  it("checking: present, before anything is known", async () => {
    render(<FollowingHome topTags={TOP_LIST} client={fakeClient([], { deferred: true }).client} />);
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.queryByRole("tab")).toBeNull();
    expect(expectOneInfoLink().className.split(" ")).toContain(mini.homeInfo);
  });

  for (const [name, follows, settled] of [
    ["outside Farcaster", "outside", () => screen.getByText(OUTSIDE_COPY)],
    ["no follows", [], () => screen.getByRole("heading", { name: NO_FOLLOWS_TITLE })],
    ["with follows", [BASE], () => screen.getByRole("tablist")],
  ] as const) {
    it(`${name}: the same element as while checking, and it keeps keyboard focus`, async () => {
      const { client, decide } = fakeClient(follows === "outside" ? "outside" : [...follows], { deferred: true });
      render(<FollowingHome topTags={TOP_LIST} client={client} />);
      await act(() => new Promise((r) => setTimeout(r, 20)));
      const info = expectOneInfoLink();
      info.focus();
      expect(document.activeElement).toBe(info);
      await act(async () => decide());
      await waitFor(() => expect(settled()).toBeTruthy());
      expect(expectOneInfoLink()).toBe(info);
      expect(document.activeElement).toBe(info);
      // Not inside the tabs: they keep the row's right end free for it.
      expect(screen.queryByRole("tablist")?.contains(info) ?? false).toBe(false);
    });
  }

  it("a first follow: the same element; the title stays under the tabs", async () => {
    const { client, writes } = fakeClient([]);
    render(<FollowingHome topTags={TOP_LIST} client={client} />);
    await waitFor(() => expect(screen.getByRole("heading", { name: NO_FOLLOWS_TITLE })).toBeTruthy());
    const info = expectOneInfoLink();
    fireEvent.click(screen.getByRole("button", { name: "Follow #Base" }));
    expect(screen.getByRole("tablist")).toBeTruthy();
    expect(screen.getByRole("heading", { name: NO_FOLLOWS_TITLE })).toBeTruthy();
    expect(expectOneInfoLink()).toBe(info);
    await waitFor(() => expect(writes).toHaveLength(1));
    await act(async () => writes[0].respond(201, { follow: { tag: "base", display: "Base" }, added: true, firstFollow: true }));
    expect(expectOneInfoLink()).toBe(info);
  });

  it("a first follow: the kept title sits flush under the tabs (no panel padding) until the person leaves the tab", async () => {
    expect(following.topPanel).toBeTruthy();
    const { client, writes } = fakeClient([]);
    render(<FollowingHome topTags={TOP_LIST} client={client} />);
    await waitFor(() => expect(screen.getByRole("heading", { name: NO_FOLLOWS_TITLE })).toBeTruthy());
    const panel = () => document.getElementById("home-panel-top")!;
    expect(panel().className).not.toContain(following.topPanel);
    fireEvent.click(screen.getByRole("button", { name: "Follow #Base" }));
    expect(screen.getByRole("tablist")).toBeTruthy();
    expect(panel().className).not.toContain(following.topPanel);
    await waitFor(() => expect(writes).toHaveLength(1));
    await act(async () => writes[0].respond(201, { follow: { tag: "base", display: "Base" }, added: true, firstFollow: true }));
    expect(panel().className).not.toContain(following.topPanel);
    fireEvent.click(screen.getByRole("tab", { name: "Following" }));
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    expect(screen.queryByRole("heading", { name: NO_FOLLOWS_TITLE })).toBeNull();
    expect(panel().className).toContain(following.topPanel);
  });

  it("the rows line up: the first row is pulled to the top like the tabs row, and the tabs keep 52 px for the button", () => {
    const css = read("app/mini/mini.module.css");
    expect(rule(css, ".headTop")).toMatch(/margin-top: -20px;/);
    expect(rule(css, ".homeInfo")).toMatch(/position: absolute;[\s\S]*top: 0;[\s\S]*right: 4px;/);
    expect(rule(css, ".head")).toMatch(/margin-right: -12px;/);
    const tabsRow = rule(read("app/mini/following.module.css"), ".tabsRow");
    expect(tabsRow).toMatch(/margin: -20px -16px 0;/);
    expect(tabsRow).toMatch(/padding-right: 52px;/);
  });
});

describe("the home opened with ?tab=top", () => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  const open = (search: string) => window.history.replaceState(null, "", `/mini${search}`);

  it("with follows: opens on Top tags, nothing is sent, and the person can still switch tabs", async () => {
    open("?tab=top");
    const { client, writes } = fakeClient([BASE]);
    render(<FollowingHome topTags={TOP_LIST} client={client} />);
    await waitFor(() => expect(screen.getByRole("tab", { name: "Top tags" }).getAttribute("aria-selected")).toBe("true"));
    expect(screen.getByTestId("top-list").closest("[hidden]")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Following" }));
    expect(screen.getByRole("tab", { name: "Following" }).getAttribute("aria-selected")).toBe("true");
    expect(writes).toEqual([]);
  });

  it("with follows, an unknown value or none: opens on Following", async () => {
    for (const search of ["?tab=nope", ""]) {
      open(search);
      render(<FollowingHome topTags={TOP_LIST} client={fakeClient([BASE]).client} />);
      await waitFor(() => expect(screen.getByRole("tab", { name: "Following" }).getAttribute("aria-selected")).toBe("true"));
      cleanup();
    }
  });

  it("without follows and outside Farcaster: the top tags as always, nothing is followed", async () => {
    open("?tab=top");
    const none = fakeClient([]);
    render(<FollowingHome topTags={TOP_LIST} client={none.client} />);
    await waitFor(() => expect(screen.getByRole("heading", { name: NO_FOLLOWS_TITLE })).toBeTruthy());
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByRole("button", { name: "Follow #Base" })).toBeTruthy();
    expect(none.writes).toEqual([]);
    cleanup();

    render(<FollowingHome topTags={TOP_LIST} client={fakeClient("outside").client} />);
    await waitFor(() => expect(screen.getByText(OUTSIDE_COPY)).toBeTruthy());
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("the server render is the same with and without it: the page reads no query", () => {
    const html = (search: string) => {
      open(search);
      return renderToStaticMarkup(<FollowingHome topTags={TOP_LIST} client={fakeClient([BASE], { deferred: true }).client} />);
    };
    expect(html("?tab=top")).toBe(html(""));
  });

  // Back to the home reloads it on the same history entry: unmount, then mount again without touching history.
  const backToHome = async (follows: FollowedTag[] = [BASE]) => {
    cleanup();
    render(<FollowingHome topTags={TOP_LIST} client={fakeClient(follows).client} />);
    await waitFor(() => expect(screen.getByRole("tablist")).toBeTruthy());
  };
  const selected = () => screen.getAllByRole("tab").find((t) => t.getAttribute("aria-selected") === "true")?.textContent;

  it("read once: the query is dropped from the URL, other parameters kept (tagcaster-88r.44 F)", async () => {
    open("?tab=top&x=1");
    render(<FollowingHome topTags={TOP_LIST} client={fakeClient([BASE]).client} />);
    await waitFor(() => expect(selected()).toBe("Top tags"));
    expect(window.location.pathname + window.location.search).toBe("/mini?x=1");
  });

  it("Back after choosing Following: Following, not the Top tags the query asked for (tagcaster-88r.44 F)", async () => {
    open("?tab=top");
    render(<FollowingHome topTags={TOP_LIST} client={fakeClient([BASE]).client} />);
    await waitFor(() => expect(selected()).toBe("Top tags"));
    fireEvent.click(screen.getByRole("tab", { name: "Following" }));
    await backToHome();
    expect(selected()).toBe("Following");
  });

  it("Back keeps the tab chosen here, either way; a new entry (← Home, a fresh open) starts on Following", async () => {
    open("");
    render(<FollowingHome topTags={TOP_LIST} client={fakeClient([BASE]).client} />);
    await waitFor(() => expect(selected()).toBe("Following"));
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    await backToHome();
    expect(selected()).toBe("Top tags");
    // Back after a `?tab=top` open with no choice since: still Top tags, from the entry, though the query is gone.
    open("?tab=top");
    await backToHome();
    expect(selected()).toBe("Top tags");
    await backToHome();
    expect(selected()).toBe("Top tags");
    open("");
    await backToHome();
    expect(selected()).toBe("Following");
  });

  it("blocked history: `?tab=top` still opens Top tags, and choosing a tab still works", async () => {
    open("?tab=top");
    vi.spyOn(window.history, "replaceState").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    render(<FollowingHome topTags={TOP_LIST} client={fakeClient([BASE]).client} />);
    await waitFor(() => expect(selected()).toBe("Top tags"));
    fireEvent.click(screen.getByRole("tab", { name: "Following" }));
    expect(selected()).toBe("Following");
    vi.restoreAllMocks();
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
