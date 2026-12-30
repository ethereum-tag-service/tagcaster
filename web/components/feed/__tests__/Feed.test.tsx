import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EMPTY_COPY, Feed, FeedSkeleton, NO_OLDER_COPY, SUBGRAPH_ERROR_COPY, hiddenDeletedCopy } from "@/components/feed/Feed";
import type { FeedCard } from "@/lib/view/types";

const card: FeedCard = {
  key: "1",
  props: {
    tags: [{ machineName: "farcaster", display: "#Farcaster" }],
    tagger: "0xc77d66286d8832112225de79717fbaac4727a901",
    recordTime: 1795838700,
    links: { etscan: null, tx: null, farcaster: null },
    tagHref: (m) => `/tag/${m}`,
    taggerHref: "/tagger/0xc77d66286d8832112225de79717fbaac4727a901",
    cast: { state: "unavailable", reason: "not_found" },
  },
};

const render = (el: React.ReactElement) => renderToStaticMarkup(el);

describe("Feed", () => {
  it("says casts, not records (owner-approved, tagcaster-88r.48); the deleted-casts notice keeps 'records'", () => {
    expect(SUBGRAPH_ERROR_COPY).toBe("Couldn't load casts right now.");
    expect(EMPTY_COPY).toBe("No casts yet.");
    expect(NO_OLDER_COPY).toBe("No older casts.");
    expect(hiddenDeletedCopy(2)).toContain("records");
    expect(render(<FeedSkeleton />)).toContain("Loading casts…");
  });

  it("renders the error state as an alert", () => {
    const html = render(<Feed feed={{ ok: false }} older={false} newestHref="/" />);
    expect(html).toContain('role="alert"');
    expect(html).toContain(SUBGRAPH_ERROR_COPY.replace("'", "&#x27;"));
    expect(html).not.toContain("<ol");
  });

  it("renders the empty state, with custom copy", () => {
    expect(render(<Feed feed={{ ok: true, value: { cards: [], nextCursor: null } }} older={false} newestHref="/" />)).toContain(
      EMPTY_COPY,
    );
    expect(
      render(
        <Feed feed={{ ok: true, value: { cards: [], nextCursor: null } }} older={false} newestHref="/" emptyCopy="No Tagcaster casts for #x." />,
      ),
    ).toContain("No Tagcaster casts for #x.");
  });

  it("says there are no older records on an empty cursor page, with a link back", () => {
    const html = render(<Feed feed={{ ok: true, value: { cards: [], nextCursor: null } }} older newestHref="/tag/x" />);
    expect(html).toContain(NO_OLDER_COPY);
    expect(html).toContain('href="/tag/x"');
  });

  it("lists cards and links to the older page as a plain anchor", () => {
    const html = render(<Feed feed={{ ok: true, value: { cards: [card], nextCursor: "abc_-1" } }} older={false} newestHref="/" />);
    expect(html).toContain("<ol");
    expect(html.match(/<article/g)).toHaveLength(1);
    expect(html).toContain('href="?cursor=abc_-1"');
    expect(html).toContain("Load older casts");
    expect(html).not.toContain("Newest casts");
  });

  it("notes records left out because their cast was deleted, under the list", () => {
    const html = render(
      <Feed feed={{ ok: true, value: { cards: [card], nextCursor: null, hiddenDeleted: 3 } }} older={false} newestHref="/" />,
    );
    expect(html).toContain("<ol");
    expect(html).toContain(hiddenDeletedCopy(3));
    expect(render(<Feed feed={{ ok: true, value: { cards: [card], nextCursor: null, hiddenDeleted: 0 } }} older={false} newestHref="/" />)).not.toContain(
      "not shown",
    );
  });

  it("says so, with the older link, when every record on the page is left out", () => {
    const html = render(
      <Feed feed={{ ok: true, value: { cards: [], nextCursor: "abc", hiddenDeleted: 1 } }} older={false} newestHref="/" />,
    );
    expect(html).toContain(hiddenDeletedCopy(1));
    expect(html).not.toContain(EMPTY_COPY);
    expect(html).toContain("Load older casts");
  });

  it("has no load-older link on the last page", () => {
    const html = render(<Feed feed={{ ok: true, value: { cards: [card], nextCursor: null } }} older={false} newestHref="/" />);
    expect(html).not.toContain("Load older casts");
  });

  it("page buttons: Feed's own class on the site; buttonClassName (the mini app's type) only when given", () => {
    const value = { cards: [card], nextCursor: "abc" };
    const classes = (html: string) => [...html.matchAll(/<a class="([^"]*)" href="[^"]*"[^>]*>(?:Newest casts|Load older casts)</g)].map((m) => m[1]);
    const site = classes(render(<Feed feed={{ ok: true, value }} older newestHref="/" />));
    expect(site).toHaveLength(2);
    for (const c of site) expect(c).not.toContain(" ");
    const mini = classes(render(<Feed feed={{ ok: true, value }} older newestHref="/" buttonClassName="mini-type" />));
    expect(mini).toEqual(site.map((c) => `${c} mini-type`));
  });
});

describe("FeedSkeleton", () => {
  it("marks the container busy and renders skeleton cards", () => {
    const html = render(<FeedSkeleton count={3} />);
    expect(html).toContain('aria-busy="true"');
    expect(html.match(/data-skeleton="true"/g)).toHaveLength(3);
  });
});
