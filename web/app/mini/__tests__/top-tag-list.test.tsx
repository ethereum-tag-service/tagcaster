// @vitest-environment happy-dom
//
// The mini home's tag list (tagcaster-88r.45): every tag from getAllTags, 20 rows and then 50 more per "Show more
// tags", the tag count instead of the window note, and Follow on every row through the home's follow state.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
import { MINI_LINKS } from "@/lib/view/link-scheme";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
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
    const element = await TopTags();
    const list = (element.props.children as React.ReactElement<{ tags: ListTag[] }>[])[1];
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
