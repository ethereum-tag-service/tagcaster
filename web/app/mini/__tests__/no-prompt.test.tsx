// @vitest-environment happy-dom
//
// Farcaster web never asks for sign-in until the person taps (tagcaster-88r.51): the home, the tag page, the tag
// not-found and the info page open with no getToken; the sign-in button and Follow taps sign in, once; a declined or
// timed-out sign-in leaves everything usable; a token that ends mid-visit shows a sign-in button instead of asking.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ pathname: "/mini" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ refresh: () => {} }),
  notFound: () => {
    throw new Error("NEXT_HTTP_ERROR_FALLBACK;404");
  },
}));

import { DeleteMyData } from "@/app/mini/DeleteMyData";
import { FollowButton } from "@/app/mini/FollowButton";
import { FollowingHome, NO_FOLLOWS_TITLE, SEE_TOP_TAGS, SIGN_IN_COPY } from "@/app/mini/FollowingHome";
import { NO_CASTS_COPY as NO_CASTS_COPY_TAG, NOT_FOUND_COPY, TagNotFound } from "@/app/mini/TagNotFound";
import { TopTagList, type ListTag } from "@/app/mini/TopTagList";
import { SUBGRAPH_ERROR_COPY } from "@/components/feed/Feed";
import { CLIENT_MESSAGES, createMiniApiClient, createMiniAuthSource, REQUEST_TIMEOUT_MS } from "@/lib/mini/api-client";
import type { FollowedTag, FollowingCard } from "@/lib/mini/following";

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

const TAGS: ListTag[] = [
  { display: "#Base", machineName: "base", recordCount: 72 },
  { display: "#NFT", machineName: "nft", recordCount: 46 },
  { display: "#onchain", machineName: "onchain", recordCount: 44 },
];

const card = (key: string, matched: string[]): FollowingCard => ({
  key,
  matched,
  card: {
    tags: matched.map((m) => ({ machineName: m, display: m })),
    tagger: "0xc77d66286d8832112225de79717fbaac4727a901",
    recordTime: 1_800_000_000,
    links: { etscan: null, tx: null, farcaster: null },
    taggerHref: "https://tagcaster.app/tagger/0xc77d66286d8832112225de79717fbaac4727a901",
    cast: { state: "unavailable", reason: "fetch_failed" },
  },
});

type SignIn = "approve" | "decline" | "hold";

/**
 * A Farcaster host and Tagcaster's API. `web`: Farcaster web (sign-in only after a tap) or mobile. The host's
 * sign-in approves, declines, or waits for `approve()` / `decline()`. Like the SDK, an approved token stays in memory
 * (`token`) until `expire()`. The server keeps the follow list; POST adds (an already followed tag stays), DELETE
 * removes; GET /api/following answers with the list and one card per follow, with a next cursor.
 */
function host({
  web = true,
  follows = [] as FollowedTag[],
  signIn = "approve" as SignIn,
  holdPosts = false,
  postError = null as { status: number; code: string; message: string } | null,
} = {}) {
  const server = [...follows];
  const calls: { method: string; path: string; body?: unknown }[] = [];
  let token: string | undefined;
  let settle: { approve: () => void; decline: () => void } | null = null;
  const heldPosts: (() => void)[] = [];
  // The host's answer to the next sign-in; a test may change it mid-way.
  // `older`: what a page after the first is (another with a cursor, the last one, or no feed: a subgraph outage).
  // `failLists`: how many follow-list reads to answer 503 before answering normally.
  // `failFollows` / `hangFollows`: how many GET /api/follows to answer 503, or never answer, before answering normally.
  const mode = { signIn, older: "page" as "page" | "last" | "null", failLists: 0, failFollows: 0, hangFollows: 0 };
  const getToken = vi.fn(
    () =>
      new Promise<{ token: string }>((resolve, reject) => {
        const approve = () => {
          token = "t";
          resolve({ token: "t" });
        };
        const decline = () => reject(new Error("rejected_by_user"));
        if (mode.signIn === "approve") approve();
        else if (mode.signIn === "decline") decline();
        else settle = { approve, decline };
      }),
  );
  const auth = createMiniAuthSource();
  auth.set({
    getToken,
    get token() {
      return token;
    },
    web,
  });
  const client = createMiniApiClient({
    auth,
    fetch: async (path, init) => {
      const method = init.method ?? "GET";
      const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, path, body });
      const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status });
      if (method === "POST") {
        if (holdPosts) await new Promise<void>((release) => heldPosts.push(release));
        if (postError) return json(postError.status, { error: { code: postError.code, message: postError.message } });
        const display = String(body.tag).slice(1);
        const tag = display.toLowerCase();
        const added = !server.some((f) => f.tag === tag);
        if (added) server.push({ tag, display });
        return json(added ? 201 : 200, { follow: { tag, display }, added, firstFollow: added && server.length === 1 });
      }
      if (method === "DELETE") {
        const tag = decodeURIComponent(path.split("/").pop() ?? "");
        const i = server.findIndex((f) => f.tag === tag);
        if (i >= 0) server.splice(i, 1);
        if (path === "/api/me/data") return json(200, { deleted: { follows: 0, events: 0 } });
        return json(200, { tag, removed: i >= 0 });
      }
      if (path.startsWith("/api/following")) {
        if (mode.failLists > 0) {
          mode.failLists--;
          return json(503, { error: { code: "unavailable", message: "Following is unavailable right now. Try again soon." } });
        }
        const read = [...server];
        const older = path.includes("cursor=");
        const feed =
          older && mode.older === "null"
            ? null
            : { cards: read.map((f) => card(older ? `${f.tag}-older` : f.tag, [f.tag])), nextCursor: older && mode.older === "last" ? null : "c1", hiddenDeleted: 0 };
        return json(200, { follows: read, count: read.length, limit: 100, tag: null, feed });
      }
      if (mode.failFollows > 0) {
        mode.failFollows--;
        return json(503, { error: { code: "unavailable", message: "Follows are unavailable right now. Try again soon." } });
      }
      if (mode.hangFollows > 0) {
        mode.hangFollows--;
        return new Promise<Response>(() => {});
      }
      return json(200, { follows: server.map((f) => ({ ...f, followedAt: "2026-12-30T00:00:00.000Z" })), count: server.length, limit: 100 });
    },
  });
  return {
    client,
    getToken,
    calls,
    posts: () => calls.filter((c) => c.method === "POST"),
    server,
    expire: () => (token = undefined),
    approve: () => act(async () => settle?.approve()),
    decline: () => act(async () => settle?.decline()),
    mode,
    heldPosts: () => heldPosts.length,
    releasePosts: () => act(async () => heldPosts.splice(0).forEach((release) => release())),
  };
}

const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));
const home = (h: ReturnType<typeof host>) => render(<FollowingHome topTags={<TopTagList tags={TAGS} />} client={h.client} />);
const signInButton = () => screen.getByRole("button", { name: SIGN_IN_COPY });
async function signedOutShown() {
  await waitFor(() => expect(screen.getByRole("button", { name: SIGN_IN_COPY })).toBeTruthy());
}

describe("Farcaster web, home: nothing asks on open", () => {
  it("'Follow a tag', the sign-in button, the search and every row with Follow; no tabs; no getToken, no request", async () => {
    const h = host({ follows: [{ tag: "base", display: "Base" }] });
    render(
      <StrictMode>
        <FollowingHome topTags={<TopTagList tags={TAGS} />} client={h.client} />
      </StrictMode>,
    );
    await signedOutShown();
    await settle();
    expect(h.getToken).not.toHaveBeenCalled();
    expect(h.calls).toEqual([]);
    expect(screen.getByRole("heading", { name: NO_FOLLOWS_TITLE })).toBeTruthy();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByRole("searchbox", { name: "Search tags" })).toBeTruthy();
    // The button sits between the title and the search field.
    const title = screen.getByRole("heading", { name: NO_FOLLOWS_TITLE });
    const field = screen.getByRole("searchbox", { name: "Search tags" });
    expect(title.compareDocumentPosition(signInButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(signInButton().compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Every row shows Follow, even #Base (not known until sign-in).
    for (const t of ["Base", "NFT", "onchain"]) expect(screen.getByRole("button", { name: `Follow #${t}` })).toBeTruthy();
  });

  it("mobile still signs in on open, as before", async () => {
    const h = host({ web: false, follows: [{ tag: "base", display: "Base" }] });
    home(h);
    await waitFor(() => expect(screen.getByRole("tablist")).toBeTruthy());
    expect(h.getToken).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: SIGN_IN_COPY })).toBeNull();
  });
});

describe("Farcaster web, the sign-in button", () => {
  it("with follows: one sign-in, then Following, focused on its tab", async () => {
    const h = host({ follows: [{ tag: "base", display: "Base" }] });
    home(h);
    await signedOutShown();
    signInButton().focus();
    fireEvent.click(signInButton());
    await waitFor(() => expect(screen.getByRole("tab", { name: "Following" }).getAttribute("aria-selected")).toBe("true"));
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Following" }));
    expect(h.getToken).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: SIGN_IN_COPY })).toBeNull();
  });

  it("with no follows: the no-follows home in place, the same search field and list, focus on the title", async () => {
    const h = host();
    home(h);
    await signedOutShown();
    const field = screen.getByRole("searchbox", { name: "Search tags" }) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "n" } });
    const list = screen.getByRole("list");
    signInButton().focus();
    fireEvent.click(signInButton());
    await waitFor(() => expect(screen.queryByRole("button", { name: SIGN_IN_COPY })).toBeNull());
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByRole("searchbox", { name: "Search tags" })).toBe(field);
    expect(field.value).toBe("n");
    expect(screen.getByRole("list")).toBe(list);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: NO_FOLLOWS_TITLE }));
  });

  it("declined: the sign-in failure message by the button, nothing asks again until the next tap", async () => {
    const h = host({ signIn: "decline" });
    home(h);
    await signedOutShown();
    fireEvent.click(signInButton());
    await waitFor(() => expect(screen.getByText(CLIENT_MESSAGES.sign_in_failed)).toBeTruthy());
    expect(screen.getByText(CLIENT_MESSAGES.sign_in_failed).getAttribute("role")).toBe("status");
    await settle();
    expect(h.getToken).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Follow #Base" })).toBeTruthy();
    fireEvent.click(signInButton());
    await waitFor(() => expect(h.getToken).toHaveBeenCalledTimes(2));
  });

  it("taps while a sign-in is out open no second prompt", async () => {
    const h = host({ signIn: "hold" });
    home(h);
    await signedOutShown();
    fireEvent.click(signInButton());
    fireEvent.click(signInButton());
    await waitFor(() => expect(h.getToken).toHaveBeenCalledTimes(1));
    expect(signInButton().getAttribute("aria-busy")).toBe("true");
    await settle();
    expect(h.getToken).toHaveBeenCalledTimes(1);
    await h.approve();
    await waitFor(() => expect(screen.queryByRole("button", { name: SIGN_IN_COPY })).toBeNull());
  });
});

describe("Farcaster web, Follow signs in and then follows, once", () => {
  it("a row: one sign-in, one POST, then the tabs on Top tags with the row followed; the search stays", async () => {
    const h = host();
    home(h);
    await signedOutShown();
    const field = screen.getByRole("searchbox", { name: "Search tags" }) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "ba" } });
    const list = screen.getByRole("list");
    const button = screen.getByRole("button", { name: "Follow #Base" });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole("tablist")).toBeTruthy());
    await settle();
    expect(h.getToken).toHaveBeenCalledTimes(1);
    expect(h.posts()).toEqual([{ method: "POST", path: "/api/follows", body: { tag: "#Base" } }]);
    expect(screen.getByRole("tab", { name: "Top tags" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: "Unfollow #Base" })).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(field.value).toBe("ba");
    expect(screen.getByRole("list")).toBe(list);
    expect(screen.queryByRole("button", { name: SIGN_IN_COPY })).toBeNull();
  });

  it("a tag already followed ends as followed, never unfollowed", async () => {
    const h = host({ follows: [{ tag: "base", display: "Base" }] });
    home(h);
    await signedOutShown();
    fireEvent.click(screen.getByRole("button", { name: "Follow #Base" }));
    await waitFor(() => expect(screen.getByRole("tablist")).toBeTruthy());
    await settle();
    expect(h.posts()).toHaveLength(1);
    expect(h.calls.filter((c) => c.method === "DELETE")).toEqual([]);
    expect(h.server).toEqual([{ tag: "base", display: "Base" }]);
    expect(screen.getByRole("button", { name: "Unfollow #Base" })).toBeTruthy();
  });

  it("declined: the message by that row, still signed out, no POST, no new prompt until a tap", async () => {
    const h = host({ signIn: "decline" });
    home(h);
    await signedOutShown();
    fireEvent.click(screen.getByRole("button", { name: "Follow #NFT" }));
    await waitFor(() => expect(screen.getByText(CLIENT_MESSAGES.sign_in_failed)).toBeTruthy());
    await settle();
    expect(screen.getByRole("button", { name: "Follow #NFT" })).toBeTruthy();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(signInButton()).toBeTruthy();
    expect(h.posts()).toEqual([]);
    expect(h.getToken).toHaveBeenCalledTimes(1);
  });

  it("a second tap while the sign-in is out (the same row, another row, the sign-in button): one prompt, each follow sent once", async () => {
    const h = host({ signIn: "hold" });
    home(h);
    await signedOutShown();
    fireEvent.click(screen.getByRole("button", { name: "Follow #Base" }));
    fireEvent.click(screen.getByRole("button", { name: "Unfollow #Base" }));
    fireEvent.click(screen.getByRole("button", { name: "Follow #NFT" }));
    fireEvent.click(signInButton());
    await waitFor(() => expect(h.getToken).toHaveBeenCalledTimes(1));
    await settle();
    expect(h.getToken).toHaveBeenCalledTimes(1);
    signInButton().focus();
    await h.approve();
    await waitFor(() => expect(h.posts()).toHaveLength(2));
    await settle();
    expect(h.posts().map((p) => p.body)).toEqual([{ tag: "#Base" }, { tag: "#NFT" }]);
    // The sign-in button had focus and is gone: the kept title has it, not the page.
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: NO_FOLLOWS_TITLE }));
    expect(screen.getByRole("button", { name: "Unfollow #Base" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Unfollow #NFT" })).toBeTruthy();
  });

  it("'Follow #x' from a search with no match signs in, then follows once", async () => {
    const h = host();
    home(h);
    await signedOutShown();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search tags" }), { target: { value: "surfboard" } });
    fireEvent.click(screen.getByRole("button", { name: "Follow #surfboard" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Unfollow #surfboard" })).toBeTruthy());
    await waitFor(() => expect(screen.getByRole("tablist")).toBeTruthy());
    expect(h.posts().map((p) => p.body)).toEqual([{ tag: "#surfboard" }]);
    expect(h.getToken).toHaveBeenCalledTimes(1);
  });
});

describe("Farcaster web, the sign-in button then Follow, the list answered before the follow", () => {
  for (const follows of [[], [{ tag: "base", display: "Base" }]] as FollowedTag[][]) {
    it(`${follows.length ? "with" : "without"} follows: Top tags with the row in place and focused, the title kept, never Following`, async () => {
      const h = host({ follows, signIn: "hold", holdPosts: true });
      home(h);
      await signedOutShown();
      fireEvent.click(signInButton());
      const row = screen.getByRole("button", { name: "Follow #NFT" });
      row.focus();
      fireEvent.click(row);
      await waitFor(() => expect(h.getToken).toHaveBeenCalledTimes(1));
      await h.approve();
      // The GET is answered; the POST is still out.
      await waitFor(() => expect(screen.queryByRole("button", { name: SIGN_IN_COPY })).toBeNull());
      await settle();
      expect(h.heldPosts()).toBe(1);
      expect(screen.getByRole("tab", { name: "Top tags" }).getAttribute("aria-selected")).toBe("true");
      expect(screen.getByRole("tabpanel", { name: "Top tags" }).hidden).toBe(false);
      expect(screen.getByRole("heading", { name: NO_FOLLOWS_TITLE })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Unfollow #NFT" })).toBe(row);
      expect(document.activeElement).toBe(row);
      await h.releasePosts();
      await waitFor(() => expect(row.getAttribute("aria-busy")).toBeNull());
      await settle();
      expect(screen.getByRole("tab", { name: "Top tags" }).getAttribute("aria-selected")).toBe("true");
      expect(screen.getByRole("button", { name: "Unfollow #NFT" })).toBe(row);
      expect(document.activeElement).toBe(row);
      expect(h.posts()).toHaveLength(1);
      expect(h.getToken).toHaveBeenCalledTimes(1);
    });
  }
});

describe("Farcaster web, a Follow that signs in but fails", () => {
  const LIMIT = { status: 409, code: "limit_reached", message: "You can follow up to 100 tags." };
  for (const follows of [[], [{ tag: "base", display: "Base" }]] as FollowedTag[][]) {
    it(`${follows.length ? "with" : "without"} follows: the signed-in home with no new prompt, the message by the row, the row in place`, async () => {
      const h = host({ follows, postError: LIMIT });
      home(h);
      await signedOutShown();
      const row = screen.getByRole("button", { name: "Follow #NFT" });
      row.focus();
      fireEvent.click(row);
      await waitFor(() => expect(screen.getByText(LIMIT.message)).toBeTruthy());
      await waitFor(() => expect(screen.queryByRole("button", { name: SIGN_IN_COPY })).toBeNull());
      await settle();
      expect(h.getToken).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("button", { name: "Follow #NFT" })).toBe(row);
      expect(document.activeElement).toBe(row);
      expect(screen.getByText(LIMIT.message)).toBeTruthy();
      expect(screen.getByRole("heading", { name: NO_FOLLOWS_TITLE })).toBeTruthy();
      if (follows.length) {
        expect(screen.getByRole("tab", { name: "Top tags" }).getAttribute("aria-selected")).toBe("true");
        expect(screen.getByRole("button", { name: "Unfollow #Base" })).toBeTruthy();
      } else {
        expect(screen.queryByRole("tablist")).toBeNull();
      }
    });
  }

  it("declined: still signed out, nothing asks (no list read)", async () => {
    const h = host({ signIn: "decline" });
    home(h);
    await signedOutShown();
    fireEvent.click(screen.getByRole("button", { name: "Follow #NFT" }));
    await waitFor(() => expect(screen.getByText(CLIENT_MESSAGES.sign_in_failed)).toBeTruthy());
    await settle();
    expect(signInButton()).toBeTruthy();
    expect(h.getToken).toHaveBeenCalledTimes(1);
    expect(h.calls).toEqual([]);
  });
});

describe("Farcaster web, a failed Follow does not decide where a later sign-in lands", () => {
  const LIMIT = { status: 409, code: "limit_reached", message: "You can follow up to 100 tags." };

  it("Follow declined, then the sign-in button: Following (with follows), no title kept under Top tags", async () => {
    const h = host({ follows: [{ tag: "base", display: "Base" }], signIn: "decline" });
    home(h);
    await signedOutShown();
    fireEvent.click(screen.getByRole("button", { name: "Follow #NFT" }));
    await waitFor(() => expect(screen.getByText(CLIENT_MESSAGES.sign_in_failed)).toBeTruthy());
    h.mode.signIn = "approve";
    signInButton().focus();
    fireEvent.click(signInButton());
    await waitFor(() => expect(screen.getByRole("tab", { name: "Following" }).getAttribute("aria-selected")).toBe("true"));
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Following" }));
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    // keepIntro is not left on by the declined follow: the Top tags panel has its own (hidden) heading only.
    expect(screen.queryByRole("heading", { name: NO_FOLLOWS_TITLE })).toBeNull();
  });

  it("Follow signs in but fails and the reload fails too, then the sign-in button: Following, no new prompt", async () => {
    const h = host({ follows: [{ tag: "base", display: "Base" }], postError: LIMIT });
    h.mode.failLists = 1;
    home(h);
    await signedOutShown();
    fireEvent.click(screen.getByRole("button", { name: "Follow #NFT" }));
    await waitFor(() => expect(screen.getByText(LIMIT.message)).toBeTruthy());
    await settle();
    expect(signInButton()).toBeTruthy();
    fireEvent.click(signInButton());
    await waitFor(() => expect(screen.getByRole("tab", { name: "Following" }).getAttribute("aria-selected")).toBe("true"));
    expect(h.getToken).toHaveBeenCalledTimes(1);
  });

  it("sign-in button, then Follow, both on one sign-in that is declined: the message under the button too", async () => {
    const h = host({ signIn: "hold" });
    home(h);
    await signedOutShown();
    fireEvent.click(signInButton());
    fireEvent.click(screen.getByRole("button", { name: "Follow #NFT" }));
    await waitFor(() => expect(h.getToken).toHaveBeenCalledTimes(1));
    await h.decline();
    const region = signInButton().parentElement?.querySelector('[role="status"]');
    await waitFor(() => expect(region?.textContent).toBe(CLIENT_MESSAGES.sign_in_failed));
    expect(signInButton().getAttribute("aria-busy")).toBeNull();
    expect(h.calls).toEqual([]);
  });
});

describe("Farcaster web, a token that ends mid-visit asks only on a tap", () => {
  async function pagingSignIn(h: ReturnType<typeof host>) {
    home(h);
    await signedOutShown();
    fireEvent.click(signInButton());
    await waitFor(() => expect(screen.getByRole("heading", { name: "Following" })).toBeTruthy());
    await settle();
    h.expire();
    fireEvent.click(screen.getByRole("button", { name: "Load older casts" }));
    await waitFor(() => expect(screen.getByRole("button", { name: SIGN_IN_COPY })).toBeTruthy());
    return screen.getByRole("button", { name: SIGN_IN_COPY });
  }

  it("paging sign-in whose answer is the last page: the button goes, the Following tab takes focus without scrolling", async () => {
    const h = host({ follows: [{ tag: "base", display: "Base" }] });
    const button = await pagingSignIn(h);
    h.mode.older = "last";
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    try {
      button.focus();
      fireEvent.click(button);
      const tab = screen.getByRole("tab", { name: "Following" });
      await waitFor(() => expect(document.activeElement).toBe(tab));
      expect(screen.queryByRole("button", { name: "Load older casts" })).toBeNull();
      const onTab = focus.mock.contexts.flatMap((el, i) => (el === tab ? [focus.mock.calls[i]] : []));
      expect(onTab).toEqual([[{ preventScroll: true }]]);
    } finally {
      focus.mockRestore();
    }
  });

  it("paging sign-in answered with no feed (a subgraph outage): the error, focus stays on the button", async () => {
    const h = host({ follows: [{ tag: "base", display: "Base" }] });
    const button = await pagingSignIn(h);
    h.mode.older = "null";
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByText(SUBGRAPH_ERROR_COPY)).toBeTruthy());
    await settle();
    expect(screen.getByRole("button", { name: "Load older casts" })).toBe(button);
    expect(document.activeElement).toBe(button);
  });

  it("the timeline's sign-in button stays (busy) while the sign-in is out; a decline is announced in the same region; success focuses the Following tab", async () => {
    const h = host({ follows: [{ tag: "base", display: "Base" }, { tag: "nft", display: "NFT" }] });
    home(h);
    await signedOutShown();
    fireEvent.click(signInButton());
    await waitFor(() => expect(screen.getByRole("heading", { name: "Following" })).toBeTruthy());
    await settle();
    h.expire();
    fireEvent.click(within(screen.getByRole("group", { name: "Tags you follow" })).getByRole("button", { name: "#NFT" }));
    await waitFor(() => expect(screen.getByRole("button", { name: SIGN_IN_COPY })).toBeTruthy());
    const button = screen.getByRole("button", { name: SIGN_IN_COPY });
    const region = button.parentElement?.querySelector('[role="status"]');
    expect(region).toBeTruthy();
    h.mode.signIn = "hold";
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(h.getToken).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: SIGN_IN_COPY })).toBe(button);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    await settle();
    expect(h.getToken).toHaveBeenCalledTimes(2);
    await h.decline();
    await waitFor(() => expect(region?.textContent).toBe(CLIENT_MESSAGES.sign_in_failed));
    expect(screen.getByRole("button", { name: SIGN_IN_COPY })).toBe(button);
    expect(button.getAttribute("aria-busy")).toBeNull();
    expect(document.activeElement).toBe(button);
    h.mode.signIn = "approve";
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByRole("button", { name: SIGN_IN_COPY })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Following" })));
  });

  it("the paging sign-in button stays (busy) while the sign-in is out, then becomes 'Load older casts' with focus kept", async () => {
    const h = host({ follows: [{ tag: "base", display: "Base" }] });
    home(h);
    await signedOutShown();
    fireEvent.click(signInButton());
    await waitFor(() => expect(screen.getByRole("heading", { name: "Following" })).toBeTruthy());
    await settle();
    h.expire();
    fireEvent.click(screen.getByRole("button", { name: "Load older casts" }));
    await waitFor(() => expect(screen.getByRole("button", { name: SIGN_IN_COPY })).toBeTruthy());
    const button = screen.getByRole("button", { name: SIGN_IN_COPY });
    h.mode.signIn = "hold";
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(h.getToken).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: SIGN_IN_COPY })).toBe(button);
    expect(button.getAttribute("aria-busy")).toBe("true");
    // Its live region (after the button's row) is there, empty, while the sign-in is out.
    const region = button.parentElement?.nextElementSibling;
    expect(region?.getAttribute("role")).toBe("status");
    expect(region?.textContent).toBe("");
    await h.decline();
    await waitFor(() => expect(region?.textContent).toBe(CLIENT_MESSAGES.sign_in_failed));
    expect(button.parentElement?.nextElementSibling).toBe(region);
    expect(screen.getByRole("button", { name: SIGN_IN_COPY })).toBe(button);
    h.mode.signIn = "approve";
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole("button", { name: "Load older casts" })).toBe(button));
    expect(document.activeElement).toBe(button);
    expect(h.getToken).toHaveBeenCalledTimes(3);
  });

  async function signedIn(h: ReturnType<typeof host>) {
    home(h);
    await signedOutShown();
    fireEvent.click(signInButton());
    await waitFor(() => expect(screen.getByRole("heading", { name: "Following" })).toBeTruthy());
    await settle();
  }

  it("choosing a chip: a sign-in button in the timeline instead of a prompt; its tap signs in", async () => {
    const h = host({ follows: [{ tag: "base", display: "Base" }, { tag: "nft", display: "NFT" }] });
    await signedIn(h);
    h.expire();
    const row = screen.getByRole("group", { name: "Tags you follow" });
    fireEvent.click(within(row).getByRole("button", { name: "#NFT" }));
    await waitFor(() => expect(screen.getByRole("button", { name: SIGN_IN_COPY })).toBeTruthy());
    await settle();
    expect(h.getToken).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: SIGN_IN_COPY }));
    await waitFor(() => expect(screen.queryByRole("button", { name: SIGN_IN_COPY })).toBeNull());
    expect(h.getToken).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.getAllByText(/You follow/).length).toBeGreaterThan(0));
  });

  it("paging: 'Load older casts' becomes the sign-in button instead of asking; switching tabs asks nothing", async () => {
    const h = host({ follows: [{ tag: "base", display: "Base" }] });
    await signedIn(h);
    h.expire();
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    fireEvent.click(screen.getByRole("tab", { name: "Following" }));
    fireEvent.click(screen.getByRole("button", { name: "Load older casts" }));
    await waitFor(() => expect(screen.getByRole("button", { name: SIGN_IN_COPY })).toBeTruthy());
    await settle();
    expect(h.getToken).toHaveBeenCalledTimes(1);
    // The cards already shown stay.
    expect(screen.getAllByText(/You follow/).length).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: SIGN_IN_COPY }));
    await waitFor(() => expect(h.getToken).toHaveBeenCalledTimes(2));
  });
});

describe("Farcaster web, the tag page, the tag not-found and the info page", () => {
  it("the tag page's Follow: no getToken on open; a tap signs in and follows once", async () => {
    const h = host();
    render(
      <StrictMode>
        <FollowButton tag={{ display: "Base", machineName: "base" }} client={h.client} />
      </StrictMode>,
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "Follow #Base" })).toHaveProperty("disabled", false));
    await settle();
    expect(h.getToken).not.toHaveBeenCalled();
    expect(h.calls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Follow #Base" }));
    await waitFor(() => expect(h.posts()).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "Unfollow #Base" }).getAttribute("aria-busy")).toBeNull());
    expect(h.getToken).toHaveBeenCalledTimes(1);
  });

  it("the tag page's Follow, declined: back to Follow with the sign-in failure message", async () => {
    const h = host({ signIn: "decline" });
    render(<FollowButton tag={{ display: "Base", machineName: "base" }} client={h.client} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Follow #Base" })).toHaveProperty("disabled", false));
    fireEvent.click(screen.getByRole("button", { name: "Follow #Base" }));
    await waitFor(() => expect(screen.getByText(CLIENT_MESSAGES.sign_in_failed)).toBeTruthy());
    expect(screen.getByRole("button", { name: "Follow #Base" })).toBeTruthy();
    expect(h.posts()).toEqual([]);
  });

  describe("the tag not-found, signed out (tagcaster-88r.52): the tag and the sign-in button, not 'Page not found.'", () => {
    function open(h: ReturnType<typeof host>) {
      nav.pathname = "/mini/tag/base";
      window.history.replaceState(null, "", "/mini/tag/base");
      render(<TagNotFound client={h.client} />);
    }

    it("opens with no getToken and no request", async () => {
      const h = host({ follows: [{ tag: "base", display: "Base" }] });
      open(h);
      await signedOutShown();
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("#base");
      expect(screen.queryByText(NOT_FOUND_COPY)).toBeNull();
      expect(screen.getByRole("link", { name: SEE_TOP_TAGS })).toBeTruthy();
      await settle();
      expect(h.getToken).not.toHaveBeenCalled();
      expect(h.calls).toEqual([]);
    });

    it("a tap signs in once; a followed tag then shows 'No casts yet' with Unfollow, focus on its heading", async () => {
      const h = host({ follows: [{ tag: "base", display: "Base" }] });
      open(h);
      await signedOutShown();
      signInButton().focus();
      fireEvent.click(signInButton());
      await waitFor(() => expect(screen.getByText(NO_CASTS_COPY_TAG)).toBeTruthy());
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("#Base");
      await waitFor(() => expect(screen.getByRole("button", { name: "Unfollow #Base" })).toBeTruthy());
      expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
      expect(h.getToken).toHaveBeenCalledTimes(1);
      expect(h.calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /api/follows"]);
    });

    it("a tag the person does not follow: 'Page not found.' after the sign-in", async () => {
      const h = host({ follows: [{ tag: "art", display: "Art" }] });
      open(h);
      await signedOutShown();
      fireEvent.click(signInButton());
      await waitFor(() => expect(screen.getByText(NOT_FOUND_COPY)).toBeTruthy());
      expect(screen.queryByRole("button", { name: SIGN_IN_COPY })).toBeNull();
    });

    it("a declined sign-in: the button stays, with the message; nothing is read", async () => {
      const h = host({ signIn: "decline", follows: [{ tag: "base", display: "Base" }] });
      open(h);
      await signedOutShown();
      fireEvent.click(signInButton());
      await waitFor(() => expect(screen.getByText(CLIENT_MESSAGES.sign_in_failed)).toBeTruthy());
      expect(signInButton().getAttribute("aria-busy")).toBeNull();
      expect(h.calls).toEqual([]);
    });

    it("a 503 reading the list after the tap: the button stays with the message; a second tap reads it with no second sign-in", async () => {
      const h = host({ follows: [{ tag: "base", display: "Base" }] });
      h.mode.failFollows = 1;
      open(h);
      await signedOutShown();
      signInButton().focus();
      fireEvent.click(signInButton());
      await waitFor(() => expect(screen.getByText("Follows are unavailable right now. Try again soon.")).toBeTruthy());
      expect(screen.queryByText(NOT_FOUND_COPY)).toBeNull();
      expect(signInButton().getAttribute("aria-busy")).toBeNull();
      expect(document.activeElement).toBe(signInButton());
      fireEvent.click(signInButton());
      await waitFor(() => expect(screen.getByText(NO_CASTS_COPY_TAG)).toBeTruthy());
      expect(h.getToken).toHaveBeenCalledTimes(1);
      expect(h.calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /api/follows", "GET /api/follows"]);
    });

    it("a timeout reading the list after the tap: the button stays with the message; a second tap reads it with no second sign-in", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const h = host({ follows: [{ tag: "base", display: "Base" }] });
        h.mode.hangFollows = 1;
        open(h);
        await signedOutShown();
        fireEvent.click(signInButton());
        await waitFor(() => expect(h.calls).toHaveLength(1));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
        });
        await waitFor(() => expect(screen.getByText(CLIENT_MESSAGES.timeout)).toBeTruthy());
        expect(screen.queryByText(NOT_FOUND_COPY)).toBeNull();
        expect(signInButton().getAttribute("aria-busy")).toBeNull();
        fireEvent.click(signInButton());
        await waitFor(() => expect(screen.getByText(NO_CASTS_COPY_TAG)).toBeTruthy());
        expect(h.getToken).toHaveBeenCalledTimes(1);
        expect(h.calls).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("while the sign-in is out the button stays mounted and busy; a second tap does not ask again", async () => {
      const h = host({ signIn: "hold", follows: [{ tag: "base", display: "Base" }] });
      open(h);
      await signedOutShown();
      fireEvent.click(signInButton());
      await waitFor(() => expect(signInButton().getAttribute("aria-busy")).toBe("true"));
      fireEvent.click(signInButton());
      await settle();
      expect(h.getToken).toHaveBeenCalledTimes(1);
      await h.approve();
      await waitFor(() => expect(screen.getByText(NO_CASTS_COPY_TAG)).toBeTruthy());
    });
  });

  it("the info page's delete button: no getToken on open; the confirm tap may sign in", async () => {
    const h = host();
    render(<DeleteMyData client={h.client} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Unfollow all and delete my data" })).toHaveProperty("disabled", false));
    await settle();
    expect(h.getToken).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Unfollow all and delete my data" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(h.getToken).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(h.calls.map((c) => c.path)).toEqual(["/api/me/data"]));
  });
});
