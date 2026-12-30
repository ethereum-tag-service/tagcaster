// @vitest-environment happy-dom
//
// The mini home's tag list (tagcaster-88r.45): every tag from getAllTags, 20 rows and then 50 more per "Show more
// tags", the tag count instead of the window note, and Follow on every row through the home's follow state.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getAllTags: vi.fn(), loadSubgraph: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/mini",
  useRouter: () => ({ refresh: () => {} }),
  notFound: () => {
    throw new Error("NEXT_HTTP_ERROR_FALLBACK;404");
  },
}));
vi.mock("@/lib/subgraph", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/subgraph")>()),
  getAllTags: mocks.getAllTags,
}));
// loadSubgraph's own error handling is tested with the loaders; here it passes the read through or fails.
vi.mock("@/lib/view/load", () => ({ loadSubgraph: mocks.loadSubgraph }));

import { FollowingHome } from "@/app/mini/FollowingHome";
import { TopTags } from "@/app/mini/TopTags";
import { FIRST_ROWS, MORE_ROWS, SHOW_MORE_TAGS, TopTagList, type ListTag } from "@/app/mini/TopTagList";
import mini from "@/app/mini/mini.module.css";
import { createMiniApiClient, createMiniAuthSource } from "@/lib/mini/api-client";
import type { FollowedTag, FollowingResponse } from "@/lib/mini/following";
import type { TopTag } from "@/lib/subgraph";
import { HOME_PLACE_KEY, readHomePlace } from "@/lib/mini/home-place";
import { MINI_LINKS } from "@/lib/view/link-scheme";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // The list keeps its place in history.state; one window serves every test.
  window.history.replaceState(null, "", "/");
});

const tagsOf = (n: number): ListTag[] =>
  Array.from({ length: n }, (_, i) => ({ display: `#Tag${i + 1}`, machineName: `tag${i + 1}`, recordCount: n - i }));

const rows = () => screen.queryAllByRole("listitem");
const showMore = () => screen.queryByRole("button", { name: SHOW_MORE_TAGS });

describe("TopTagList: 20 rows, then 50 at a time, then the end", () => {
  it("75 tags: 20, then 70, then 75 with the button gone; focus on each first new row's link", () => {
    render(<TopTagList tags={tagsOf(75)} />);
    expect(FIRST_ROWS).toBe(20);
    expect(MORE_ROWS).toBe(50);
    expect(rows()).toHaveLength(20);
    const button = showMore()!;
    expect(button.className.split(" ")).toEqual(expect.arrayContaining([mini.button, mini.showMore]));
    const first = rows()[0];

    fireEvent.click(button);
    expect(rows()).toHaveLength(70);
    expect(document.activeElement).toBe(within(rows()[20]).getByRole("link"));
    expect(document.activeElement?.textContent).toBe("#Tag21");
    // Rows already shown are the same elements: nothing above the new rows is re-created.
    expect(rows()[0]).toBe(first);

    fireEvent.click(showMore()!);
    expect(rows()).toHaveLength(75);
    expect(showMore()).toBeNull();
    expect(document.activeElement?.textContent).toBe("#Tag71");
    expect(rows()[0]).toBe(first);
  });

  it("exactly 20 tags, or fewer, shows no button", () => {
    render(<TopTagList tags={tagsOf(20)} />);
    expect(rows()).toHaveLength(20);
    expect(showMore()).toBeNull();
    cleanup();
    render(<TopTagList tags={tagsOf(3)} />);
    expect(rows()).toHaveLength(3);
    expect(showMore()).toBeNull();
  });

  it("21 tags: one more row, then no button", () => {
    render(<TopTagList tags={tagsOf(21)} />);
    fireEvent.click(showMore()!);
    expect(rows()).toHaveLength(21);
    expect(showMore()).toBeNull();
  });

  it("a row: the tag links to its mini page, with its all-time count", () => {
    render(<TopTagList tags={[{ display: "#Base", machineName: "base", recordCount: 1 }, { display: "onchain", machineName: "onchain", recordCount: 1234 }]} />);
    expect(screen.getByRole("link", { name: "#Base" }).getAttribute("href")).toBe(MINI_LINKS.tagHref("base"));
    expect(screen.getByRole("link", { name: "#onchain" }).getAttribute("href")).toBe(MINI_LINKS.tagHref("onchain"));
    // One record per cast: the count says casts, as the site's /tags does.
    expect(screen.getByText("1 cast")).toBeTruthy();
    expect(screen.getByText("1,234 casts")).toBeTruthy();
    expect(screen.queryByText(/records?$/)).toBeNull();
  });
});

describe("TopTagList: the place kept for Back (tagcaster-88r.47)", () => {
  const keep = (place: Record<string, unknown>) => window.history.replaceState({ __NA: true, [HOME_PLACE_KEY]: place }, "", "/mini");

  it("'Show more tags' keeps the count in this history entry, with other state untouched", () => {
    window.history.replaceState({ __NA: true }, "", "/mini");
    render(<TopTagList tags={tagsOf(120)} />);
    fireEvent.click(showMore()!);
    expect(readHomePlace().shown).toBe(70);
    expect(window.history.state.__NA).toBe(true);
  });

  it("the server renders 20 rows whatever is kept; hydrating matches, then the kept rows show", async () => {
    keep({ shown: 70 });
    const container = document.createElement("div");
    container.innerHTML = renderToString(<TopTagList tags={tagsOf(120)} />);
    expect(container.querySelectorAll("li")).toHaveLength(20);
    document.body.appendChild(container);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const recoverable: unknown[] = [];
    let root: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      root = hydrateRoot(container, <TopTagList tags={tagsOf(120)} />, { onRecoverableError: (e) => recoverable.push(e) });
    });
    expect(recoverable).toEqual([]);
    expect(errors).not.toHaveBeenCalled();
    expect(container.querySelectorAll("li")).toHaveLength(70);
    act(() => root!.unmount());
    container.remove();
  });

  it("a kept count is bounded by the list; a bad one is ignored; a new entry starts at 20", () => {
    keep({ shown: 99_999 });
    render(<TopTagList tags={tagsOf(75)} />);
    expect(rows()).toHaveLength(75);
    expect(showMore()).toBeNull();
    cleanup();
    keep({ shown: "70" });
    render(<TopTagList tags={tagsOf(75)} />);
    expect(rows()).toHaveLength(20);
    cleanup();
    window.history.replaceState(null, "", "/mini");
    render(<TopTagList tags={tagsOf(75)} />);
    expect(rows()).toHaveLength(20);
  });

  it("after a restore, 'Show more tags' goes on from the kept rows", () => {
    keep({ shown: 70 });
    render(<TopTagList tags={tagsOf(200)} />);
    fireEvent.click(showMore()!);
    expect(rows()).toHaveLength(120);
    expect(document.activeElement?.textContent).toBe("#Tag71");
    expect(readHomePlace().shown).toBe(120);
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
    // The list's top on screen, and the page's scroll.
    const at = { listTop: 0, scrollY: 0 };
    vi.spyOn(HTMLOListElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ top: at.listTop }) as DOMRect);
    Object.defineProperty(window, "scrollY", { configurable: true, get: () => at.scrollY });
    return { resize: () => observers.slice().forEach((cb) => cb()), scrollTo, observers, at };
  }
  afterEach(() => {
    Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
    vi.unstubAllGlobals();
  });

  it("the kept scroll is applied once the kept rows are on screen, relative to the list, then never again", () => {
    const layout = stubLayout();
    // Before leaving, the top of the screen was 4000 px into the list. Now the list starts 300 px down the page.
    keep({ shown: 70, listOffset: 4000 });
    layout.at.listTop = 300;
    render(<TopTagList tags={tagsOf(120)} />);
    layout.resize();
    expect(layout.scrollTo).toHaveBeenCalledExactlyOnceWith(0, 4300);
    layout.resize();
    expect(layout.scrollTo).toHaveBeenCalledTimes(1);
    expect(layout.observers).toHaveLength(0);
  });

  it("a negative offset (the list started below the top of the screen) is restored too, never above the page", () => {
    const layout = stubLayout();
    keep({ shown: 70, listOffset: -200 });
    layout.at.listTop = 300;
    render(<TopTagList tags={tagsOf(120)} />);
    layout.resize();
    expect(layout.scrollTo).toHaveBeenCalledExactlyOnceWith(0, 100);
    cleanup();
    keep({ shown: 70, listOffset: -500 });
    render(<TopTagList tags={tagsOf(120)} />);
    layout.resize();
    expect(layout.scrollTo).toHaveBeenLastCalledWith(0, 0);
  });

  it("the person acts first (a tap, a key, a wheel): the kept scroll is dropped", () => {
    for (const event of [new Event("pointerdown"), new KeyboardEvent("keydown"), new Event("wheel"), new Event("touchstart")]) {
      const layout = stubLayout();
      keep({ shown: 70, listOffset: 4321 });
      render(<TopTagList tags={tagsOf(120)} />);
      window.dispatchEvent(event);
      layout.resize();
      expect(layout.scrollTo).not.toHaveBeenCalled();
      cleanup();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  it("no scroll is kept or applied without 'Show more tags'", () => {
    const layout = stubLayout();
    keep({ listOffset: 4321 });
    render(<TopTagList tags={tagsOf(120)} />);
    layout.resize();
    expect(layout.scrollTo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("link", { name: "#Tag3" }));
    expect(readHomePlace()).toEqual({ listOffset: 4321 });
  });

  it("leaving by a link or pagehide keeps the screen's place in the list once rows were added", () => {
    const layout = stubLayout();
    window.history.replaceState(null, "", "/mini");
    render(<TopTagList tags={tagsOf(120)} />);
    fireEvent.click(showMore()!);
    layout.at.listTop = -2200;
    const link = screen.getByRole("link", { name: "#Tag30" });
    link.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(link);
    expect(readHomePlace()).toEqual({ shown: 70, listOffset: 2200 });
    layout.at.listTop = 150;
    window.dispatchEvent(new Event("pagehide"));
    expect(readHomePlace().listOffset).toBe(-150);
  });

  it("blocked history: 20 rows, and 'Show more tags' still works", () => {
    vi.spyOn(window.history, "state", "get").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(window.history, "replaceState").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    render(<TopTagList tags={tagsOf(120)} />);
    expect(rows()).toHaveLength(20);
    fireEvent.click(showMore()!);
    expect(rows()).toHaveLength(70);
    fireEvent.click(screen.getByRole("link", { name: "#Tag30" }));
    window.dispatchEvent(new Event("pagehide"));
    vi.restoreAllMocks();
  });
});

describe("TopTags (server): getAllTags, the count, the error and empty states", () => {
  beforeEach(() => {
    mocks.getAllTags.mockReset();
    mocks.loadSubgraph.mockReset();
    mocks.loadSubgraph.mockImplementation(async (_label: string, read: () => Promise<unknown>) => ({ ok: true, value: await read() }));
  });

  const tag = (i: number): TopTag => ({ id: `0x${i}`, machineName: `tag${i}`, display: `#Tag${i}`, recordCount: 100 - i }) as TopTag;

  it("every tag, most used first as getAllTags returns them, with 'N tags' and no window note", async () => {
    mocks.getAllTags.mockResolvedValue({ tags: Array.from({ length: 673 }, (_, i) => tag(i)), recordCount: 3401, firstRecordAt: 1 });
    render(await TopTags());
    expect(mocks.loadSubgraph).toHaveBeenCalledWith("all tags", mocks.getAllTags);
    expect(screen.getByText("673 tags").className).toBe(mini.note);
    expect(screen.queryByText(/In the last/)).toBeNull();
    expect(rows()).toHaveLength(20);
    expect(rows()[0].textContent).toContain("#Tag0");
    expect(showMore()).toBeTruthy();
  });

  it("one tag: '1 tag', no button", async () => {
    mocks.getAllTags.mockResolvedValue({ tags: [tag(1)], recordCount: 1, firstRecordAt: 1 });
    render(await TopTags());
    expect(screen.getByText("1 tag")).toBeTruthy();
    expect(showMore()).toBeNull();
  });

  it("no tags: 'No tags yet.'", async () => {
    mocks.getAllTags.mockResolvedValue({ tags: [], recordCount: 0, firstRecordAt: null });
    render(await TopTags());
    expect(screen.getByText("No tags yet.")).toBeTruthy();
    expect(rows()).toHaveLength(0);
  });

  it("a subgraph failure: the error line, no list", async () => {
    mocks.loadSubgraph.mockResolvedValue({ ok: false });
    render(await TopTags());
    expect(screen.getByText("Couldn't load tags from the ETS subgraph right now.")).toBeTruthy();
    expect(rows()).toHaveLength(0);
  });

  it("only the fields a row shows cross to the browser", async () => {
    mocks.getAllTags.mockResolvedValue({ tags: [{ ...tag(1), coinAddress: "0xabc", status: "TOKENIZED" }], recordCount: 1, firstRecordAt: 1 });
    // The list itself, with its count line and search field (tagcaster-88r.49).
    const list = (await TopTags()) as React.ReactElement<{ tags: ListTag[] }>;
    expect(list.type).toBe(TopTagList);
    expect(list.props.tags).toEqual([{ display: "#Tag1", machineName: "tag1", recordCount: 99 }]);
  });
});

function fakeClient(follows: FollowedTag[]) {
  const writes: { body: unknown; respond: (status: number, body: unknown) => void }[] = [];
  const auth = createMiniAuthSource();
  auth.set({ getToken: () => Promise.resolve({ token: "t" }) });
  const client = createMiniApiClient({
    auth,
    fetch: (_p, init) =>
      new Promise<Response>((resolve) => {
        const respond = (status: number, body: unknown) => resolve(new Response(JSON.stringify(body), { status }));
        if ((init.method ?? "GET") !== "GET") {
          writes.push({ body: init.body ? JSON.parse(String(init.body)) : null, respond });
          return;
        }
        const body: FollowingResponse = { follows, count: follows.length, limit: 100, tag: null, feed: { cards: [], nextCursor: null, hiddenDeleted: 0 } };
        respond(200, body);
      }),
  });
  return { client, writes };
}

describe("in the home: Follow on revealed rows, and the rows survive tab switches", () => {
  it("a first follow from a revealed row; then Following and back keeps all 70 rows, the same elements", async () => {
    const { client, writes } = fakeClient([]);
    render(<FollowingHome topTags={<TopTagList tags={tagsOf(120)} />} client={client} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Follow #Tag1" })).toBeTruthy());
    fireEvent.click(showMore()!);
    expect(rows()).toHaveLength(70);
    const shown = rows();

    fireEvent.click(screen.getByRole("button", { name: "Follow #Tag45" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].body).toEqual({ tag: "#Tag45" });
    expect(screen.getByRole("button", { name: "Unfollow #Tag45" })).toBeTruthy();
    await act(async () => writes[0].respond(201, { follow: { tag: "tag45", display: "Tag45" }, added: true, firstFollow: true }));
    expect(screen.getByRole("tablist")).toBeTruthy();
    expect(rows()).toEqual(shown);

    fireEvent.click(screen.getByRole("tab", { name: "Following" }));
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    const panel = document.getElementById("home-panel-top")!;
    const after = within(panel).getAllByRole("listitem");
    expect(after).toHaveLength(70);
    expect(after).toEqual(shown);
    expect(within(panel).getByRole("button", { name: "Unfollow #Tag45" })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: SHOW_MORE_TAGS })).toBeTruthy();
  });

  it("Back after a first follow (tagcaster-88r.47): Top tags, with the rows shown before", async () => {
    window.history.replaceState(null, "", "/mini");
    const { client, writes } = fakeClient([]);
    render(<FollowingHome topTags={<TopTagList tags={tagsOf(120)} />} client={client} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Follow #Tag1" })).toBeTruthy());
    fireEvent.click(showMore()!);
    fireEvent.click(screen.getByRole("button", { name: "Follow #Tag45" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    await act(async () => writes[0].respond(201, { follow: { tag: "tag45", display: "Tag45" }, added: true, firstFollow: true }));
    expect(readHomePlace()).toMatchObject({ tab: "top", shown: 70 });

    // Back: the page loads again on the same history entry, now with the follow.
    cleanup();
    render(<FollowingHome topTags={<TopTagList tags={tagsOf(120)} />} client={fakeClient([{ tag: "tag45", display: "Tag45" }]).client} />);
    await waitFor(() => expect(screen.getByRole("tablist")).toBeTruthy());
    expect(screen.getByRole("tab", { name: "Top tags" }).getAttribute("aria-selected")).toBe("true");
    const panel = document.getElementById("home-panel-top")!;
    expect(panel.hidden).toBe(false);
    expect(within(panel).getAllByRole("listitem")).toHaveLength(70);
    expect(within(panel).getByRole("button", { name: "Unfollow #Tag45" })).toBeTruthy();
  });

  it("a failed first follow: no follows, the list as before, and Back still shows it with its rows", async () => {
    window.history.replaceState(null, "", "/mini");
    const { client, writes } = fakeClient([]);
    render(<FollowingHome topTags={<TopTagList tags={tagsOf(120)} />} client={client} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Follow #Tag1" })).toBeTruthy());
    fireEvent.click(showMore()!);
    fireEvent.click(screen.getByRole("button", { name: "Follow #Tag45" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    await act(async () => writes[0].respond(503, { error: { code: "unavailable", message: "Try again soon." } }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Follow #Tag45" })).toBeTruthy());
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(rows()).toHaveLength(70);

    cleanup();
    render(<FollowingHome topTags={<TopTagList tags={tagsOf(120)} />} client={fakeClient([]).client} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Follow #Tag1" })).toBeTruthy());
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(rows()).toHaveLength(70);
  });

  it("with follows: rows revealed on the Top tags tab show the followed state", async () => {
    const { client } = fakeClient([{ tag: "tag60", display: "Tag60" }]);
    render(<FollowingHome topTags={<TopTagList tags={tagsOf(120)} />} client={client} />);
    await waitFor(() => expect(screen.getByRole("tablist")).toBeTruthy());
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    const panel = document.getElementById("home-panel-top")!;
    fireEvent.click(within(panel).getByRole("button", { name: SHOW_MORE_TAGS }));
    expect(within(panel).getByRole("button", { name: "Unfollow #Tag60" })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Follow #Tag61" })).toBeTruthy();
  });
});
