// @vitest-environment happy-dom
//
// The mini home's tag search (tagcaster-88r.49): a field above the tag list that filters the tags already in the
// page, names starting with the text first; the count line; "Follow #x" when nothing matches; the search kept for Back.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/mini",
  useRouter: () => ({ refresh: () => {} }),
  notFound: () => {
    throw new Error("NEXT_HTTP_ERROR_FALLBACK;404");
  },
}));

import { FollowingHome } from "@/app/mini/FollowingHome";
import { FIRST_ROWS, SHOW_MORE_TAGS, TopTagList, type ListTag } from "@/app/mini/TopTagList";
import mini from "@/app/mini/mini.module.css";
import { createMiniApiClient, createMiniAuthSource } from "@/lib/mini/api-client";
import type { FollowedTag, FollowingResponse } from "@/lib/mini/following";
import { HOME_PLACE_KEY, MAX_QUERY_LENGTH, readHomePlace } from "@/lib/mini/home-place";
import { followableTag, matchTags, searchCountCopy, searchText } from "@/lib/mini/tag-search";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
  // The list keeps its place in history.state; one window serves every test.
  window.history.replaceState(null, "", "/");
});

// Most used first, as getAllTags returns them.
const TAGS: ListTag[] = [
  { display: "#Farcaster", machineName: "farcaster", recordCount: 319 },
  { display: "#orbit", machineName: "orbit", recordCount: 40 },
  { display: "#bitcoin", machineName: "bitcoin", recordCount: 36 },
  { display: "#BTC", machineName: "btc", recordCount: 22 },
  { display: "#habits", machineName: "habits", recordCount: 10 },
  { display: "#BitArt", machineName: "bitart", recordCount: 3 },
  { display: "#Málaga", machineName: "málaga", recordCount: 1 },
];

const tagsOf = (n: number): ListTag[] =>
  Array.from({ length: n }, (_, i) => ({ display: `#Tag${i + 1}`, machineName: `tag${i + 1}`, recordCount: n - i }));

const field = () => screen.getByRole("searchbox", { name: "Search tags" }) as HTMLInputElement;
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const names = () => screen.queryAllByRole("listitem").map((li) => within(li).getByRole("link").textContent);
const showMore = () => screen.queryByRole("button", { name: SHOW_MORE_TAGS });
const keep = (place: Record<string, unknown>) => window.history.replaceState({ __NA: true, [HOME_PLACE_KEY]: place }, "", "/mini");

describe("matching", () => {
  const folded = TAGS.map((t) => t.machineName.toLowerCase());

  it("names that start with the text first, then names that contain it, each in the list's order", () => {
    expect(matchTags(TAGS, folded, "bit").map((t) => t.machineName)).toEqual(["bitcoin", "bitart", "orbit", "habits"]);
    expect(matchTags(TAGS, folded, "")).toBe(TAGS);
    expect(matchTags(TAGS, folded, "surfboard")).toEqual([]);
  });

  it("case ignored, including beyond ASCII; a leading # and surrounding spaces ignored", () => {
    expect(searchText("  #BIT ")).toBe("BIT");
    expect(matchTags(TAGS, folded, searchText("  #BIT ")).map((t) => t.machineName)).toEqual(["bitcoin", "bitart", "orbit", "habits"]);
    expect(matchTags(TAGS, folded, "MÁLAGA").map((t) => t.machineName)).toEqual(["málaga"]);
  });

  it("the count line", () => {
    expect(searchCountCopy(687, 687, "")).toBe("687 tags");
    expect(searchCountCopy(687, 687, "  # ")).toBe("687 tags");
    expect(searchCountCopy(1, 1, "")).toBe("1 tag");
    expect(searchCountCopy(687, 7, "bit")).toBe("7 tags match");
    expect(searchCountCopy(687, 1, "btc")).toBe("1 tag matches");
    expect(searchCountCopy(687, 0, " surfboard ")).toBe("No tags match “surfboard”.");
  });

  it("'Follow #x' only for a valid tag, keyed as POST /api/follows stores it (ASCII case folded only)", () => {
    expect(followableTag("Surfboard")).toEqual({ display: "Surfboard", machineName: "surfboard" });
    expect(followableTag("ÂmNhạc")).toEqual({ display: "ÂmNhạc", machineName: "Âmnhạc" });
    for (const bad of ["", "surf board", "123", "a#b", "a".repeat(32), "surf.board"]) expect(followableTag(bad)).toBeNull();
    expect(followableTag("a".repeat(31))).not.toBeNull();
  });
});

describe("the field and the list", () => {
  it("'Search tags' as label and placeholder; 16 px search field; no × while empty", () => {
    render(<TopTagList tags={TAGS} />);
    const input = field();
    expect(input.type).toBe("search");
    expect(input.placeholder).toBe("Search tags");
    expect(input.className).toBe(mini.searchInput);
    expect(input.maxLength).toBe(MAX_QUERY_LENGTH);
    expect(input.value).toBe("");
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
    const count = screen.getByText("7 tags");
    expect(count.getAttribute("role")).toBe("status");
    expect(count.getAttribute("aria-live")).toBe("polite");
  });

  it("typing filters the list in place: the same field, focus kept, the count announced", () => {
    render(<TopTagList tags={TAGS} />);
    const input = field();
    const list = screen.getByRole("list");
    input.focus();
    type("#BIT ");
    expect(field()).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(screen.getByRole("list")).toBe(list);
    expect(names()).toEqual(["#bitcoin", "#BitArt", "#orbit", "#habits"]);
    expect(screen.getByText("4 tags match").getAttribute("role")).toBe("status");
    type("btc");
    expect(names()).toEqual(["#BTC"]);
    expect(screen.getByText("1 tag matches")).toBeTruthy();
    type("surfboard");
    expect(names()).toEqual([]);
    expect(screen.getByText("No tags match “surfboard”.")).toBeTruthy();
    // Outside the home's follow state (outside Farcaster): the message only.
    expect(screen.queryByRole("button", { name: /Follow/ })).toBeNull();
  });

  it("× clears the search and keeps focus in the field", () => {
    render(<TopTagList tags={TAGS} />);
    const input = field();
    type("bit");
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
    expect(names()).toHaveLength(TAGS.length);
    expect(screen.getByText("7 tags")).toBeTruthy();
  });

  it("Enter (the keyboard's Search key) leaves the field so the keyboard closes; the search stays", () => {
    render(<TopTagList tags={TAGS} />);
    const input = field();
    input.focus();
    type("bit");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(document.activeElement).not.toBe(input);
    expect(input.value).toBe("bit");
    expect(names()).toEqual(["#bitcoin", "#BitArt", "#orbit", "#habits"]);
  });

  it("Enter while an IME is composing stays in the field", () => {
    render(<TopTagList tags={TAGS} />);
    const input = field();
    input.focus();
    type("bit");
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(document.activeElement).toBe(input);
    // Other keys never leave the field.
    fireEvent.keyDown(input, { key: "a" });
    expect(document.activeElement).toBe(input);
  });

  it("20 matching rows, then 'Show more tags'; a changed search starts at 20 again", () => {
    render(<TopTagList tags={tagsOf(120)} />);
    // tag1, tag10-tag19, tag100-tag120: 32 names start with "tag1"; none contains it further in.
    type("tag1");
    expect(screen.getByText("32 tags match")).toBeTruthy();
    expect(names()).toHaveLength(FIRST_ROWS);
    expect(names().slice(0, 3)).toEqual(["#Tag1", "#Tag10", "#Tag11"]);
    fireEvent.click(showMore()!);
    expect(names()).toHaveLength(32);
    expect(showMore()).toBeNull();
    // Focus on the first new row's link, as without a search.
    expect(document.activeElement?.textContent).toBe(names()[20]);
    type("tag");
    expect(names()).toHaveLength(FIRST_ROWS);
    expect(showMore()).toBeTruthy();
    type("");
    expect(names()).toHaveLength(FIRST_ROWS);
    expect(screen.getByText("120 tags")).toBeTruthy();
  });
});

function fakeClient(follows: FollowedTag[]) {
  const writes: { path: string; method: string; body: unknown; respond: (status: number, body: unknown) => void }[] = [];
  const auth = createMiniAuthSource();
  auth.set({ getToken: () => Promise.resolve({ token: "t" }) });
  const client = createMiniApiClient({
    auth,
    fetch: (path, init) =>
      new Promise<Response>((resolve) => {
        const respond = (status: number, body: unknown) => resolve(new Response(JSON.stringify(body), { status }));
        const method = init.method ?? "GET";
        if (method !== "GET") {
          writes.push({ path: String(path), method, body: init.body ? JSON.parse(String(init.body)) : null, respond });
          return;
        }
        const body: FollowingResponse = { follows, count: follows.length, limit: 100, tag: null, feed: { cards: [], nextCursor: null, hiddenDeleted: 0 } };
        respond(200, body);
      }),
  });
  return { client, writes };
}

describe("no match: 'Follow #x' through the home's follow state", () => {
  it("follows a tag no cast has yet: kept search, same list and field, then a chip and Unfollow", async () => {
    const { client, writes } = fakeClient([]);
    render(<FollowingHome topTags={<TopTagList tags={TAGS} />} client={client} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Follow #Farcaster" })).toBeTruthy());
    const input = field();
    const list = screen.getByRole("list");
    input.focus();
    type("Surfboard");
    expect(screen.getByText("No tags match “Surfboard”.")).toBeTruthy();
    const button = screen.getByRole("button", { name: "Follow #Surfboard" });
    expect(button.textContent).toBe("Follow #Surfboard");

    fireEvent.click(button);
    await waitFor(() => expect(writes).toHaveLength(1));
    // The tag as typed, with its #: the server checks it and stores it under "surfboard".
    expect(writes[0]).toMatchObject({ path: "/api/follows", method: "POST", body: { tag: "#Surfboard" } });
    expect(screen.getByRole("button", { name: "Unfollow #Surfboard" }).textContent).toBe("Unfollow #Surfboard");
    // A first follow: the tabs come, with Top tags chosen; nothing in the list is re-created and the search stays.
    expect(screen.getByRole("tab", { name: "Top tags" }).getAttribute("aria-selected")).toBe("true");
    await act(async () => writes[0].respond(201, { follow: { tag: "surfboard", display: "Surfboard" }, added: true, firstFollow: true }));
    expect(field()).toBe(input);
    expect(input.value).toBe("Surfboard");
    expect(screen.getByRole("list")).toBe(list);
    expect(screen.getByRole("button", { name: "Unfollow #Surfboard" })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "Following" }));
    expect(screen.getByRole("button", { name: "#Surfboard" })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    expect(field()).toBe(input);
    expect(input.value).toBe("Surfboard");

    fireEvent.click(screen.getByRole("button", { name: "Unfollow #Surfboard" }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toMatchObject({ path: "/api/follows/surfboard", method: "DELETE" });
    expect(screen.getByRole("button", { name: "Follow #Surfboard" })).toBeTruthy();
  });

  it("a failed follow: back to 'Follow #x' with the API's message; the search stays", async () => {
    const { client, writes } = fakeClient([{ tag: "base", display: "Base" }]);
    render(<FollowingHome topTags={<TopTagList tags={TAGS} />} client={client} />);
    await waitFor(() => expect(screen.getByRole("tablist")).toBeTruthy());
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    type("surfboard");
    fireEvent.click(screen.getByRole("button", { name: "Follow #surfboard" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    await act(async () => writes[0].respond(503, { error: { code: "unavailable", message: "Follows are unavailable right now. Try again soon." } }));
    expect(screen.getByRole("button", { name: "Follow #surfboard" })).toBeTruthy();
    expect(screen.getByText("Follows are unavailable right now. Try again soon.").getAttribute("role")).toBe("status");
    expect(field().value).toBe("surfboard");
  });

  it("text that is not a valid tag: the message only", async () => {
    const { client } = fakeClient([]);
    render(<FollowingHome topTags={<TopTagList tags={TAGS} />} client={client} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Follow #Farcaster" })).toBeTruthy());
    for (const text of ["surf board", "123", "a".repeat(32), "#a#b"]) {
      type(text);
      expect(screen.getByText(`No tags match “${text}”.`)).toBeTruthy();
      expect(screen.queryAllByRole("button", { name: /^Follow / })).toEqual([]);
    }
  });
});

describe("Back keeps the search (home-place)", () => {
  it("leaving by a link keeps the search; the page loaded again on this entry shows it with its rows", () => {
    window.history.replaceState({ __NA: true }, "", "/mini");
    render(<TopTagList tags={TAGS} />);
    type("bit");
    const link = screen.getByRole("link", { name: "#orbit" });
    link.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(link);
    expect(readHomePlace()).toMatchObject({ query: "bit" });
    expect(window.history.state.__NA).toBe(true);

    cleanup();
    render(<TopTagList tags={TAGS} />);
    expect(field().value).toBe("bit");
    expect(names()).toEqual(["#bitcoin", "#BitArt", "#orbit", "#habits"]);
    expect(screen.getByText("4 tags match")).toBeTruthy();
  });

  it("'Show more tags' with a search keeps both; a new entry ('← Home', a fresh open) starts empty", () => {
    window.history.replaceState(null, "", "/mini");
    render(<TopTagList tags={tagsOf(120)} />);
    type("tag1");
    fireEvent.click(showMore()!);
    expect(readHomePlace()).toMatchObject({ query: "tag1", shown: 32 });
    cleanup();
    render(<TopTagList tags={tagsOf(120)} />);
    expect(field().value).toBe("tag1");
    expect(names()).toHaveLength(32);
    cleanup();
    window.history.replaceState(null, "", "/mini");
    render(<TopTagList tags={tagsOf(120)} />);
    expect(field().value).toBe("");
    expect(names()).toHaveLength(FIRST_ROWS);
  });

  it("typing after a restore drops the kept count; clearing the search drops it from the entry", () => {
    keep({ query: "tag1", shown: 32 });
    render(<TopTagList tags={tagsOf(120)} />);
    expect(names()).toHaveLength(32);
    type("tag");
    expect(names()).toHaveLength(FIRST_ROWS);
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    const link = screen.getByRole("link", { name: "#Tag3" });
    link.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(link);
    expect(readHomePlace()).toEqual({});
  });

  it("the server renders an empty search; hydrating matches, then the kept search and rows show", async () => {
    keep({ query: "bit" });
    const container = document.createElement("div");
    container.innerHTML = renderToString(<TopTagList tags={TAGS} />);
    expect((container.querySelector("input") as HTMLInputElement).value).toBe("");
    expect(container.querySelectorAll("li")).toHaveLength(TAGS.length);
    document.body.appendChild(container);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const recoverable: unknown[] = [];
    let root: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      root = hydrateRoot(container, <TopTagList tags={TAGS} />, { onRecoverableError: (e) => recoverable.push(e) });
    });
    expect(recoverable).toEqual([]);
    expect(errors).not.toHaveBeenCalled();
    expect((container.querySelector("input") as HTMLInputElement).value).toBe("bit");
    expect(container.querySelectorAll("li")).toHaveLength(4);
    act(() => root!.unmount());
    container.remove();
  });

  // happy-dom has no layout: the list's size changes and being on screen are stubbed.
  function stubLayout() {
    const observers: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly callback: () => void) {}
        observe() {
          observers.push(this.callback);
        }
        disconnect() {
          observers.splice(observers.indexOf(this.callback), 1);
        }
      },
    );
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const at = { listTop: 0, scrollY: 0 };
    vi.spyOn(HTMLOListElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ top: at.listTop }) as DOMRect);
    Object.defineProperty(window, "scrollY", { configurable: true, get: () => at.scrollY });
    return { resize: () => observers.slice().forEach((cb) => cb()), scrollTo, at };
  }

  it("with a search, the scroll is kept even within 20 rows, and restored relative to the list", () => {
    const layout = stubLayout();
    window.history.replaceState(null, "", "/mini");
    render(<TopTagList tags={TAGS} />);
    type("bit");
    layout.at.listTop = -120;
    const link = screen.getByRole("link", { name: "#habits" });
    link.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(link);
    expect(readHomePlace()).toEqual({ query: "bit", listOffset: 120 });

    cleanup();
    layout.at.listTop = 300;
    render(<TopTagList tags={TAGS} />);
    layout.resize();
    expect(layout.scrollTo).toHaveBeenCalledExactlyOnceWith(0, 420);
  });

  it("hydrating with a kept search: the scroll waits for the kept rows, even when the list keeps its height", async () => {
    const layout = stubLayout();
    keep({ query: "tag", listOffset: 900 });
    const container = document.createElement("div");
    container.innerHTML = renderToString(<TopTagList tags={tagsOf(120)} />);
    document.body.appendChild(container);
    layout.at.listTop = 300;
    let root: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      root = hydrateRoot(container, <TopTagList tags={tagsOf(120)} />);
    });
    // 20 rows before and after the kept search: no size change to report (the stub's observer never calls back),
    // yet the scroll is applied once the kept rows render.
    expect(layout.scrollTo).toHaveBeenCalledExactlyOnceWith(0, 1200);
    layout.resize();
    expect(layout.scrollTo).toHaveBeenCalledTimes(1);
    expect((container.querySelector("input") as HTMLInputElement).value).toBe("tag");
    act(() => root!.unmount());
    container.remove();
  });
});
