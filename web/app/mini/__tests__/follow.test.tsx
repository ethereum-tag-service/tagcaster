import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ pathname: "/mini/tag/base" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));

import { FollowButton, FollowButtonView, OUTSIDE_COPY } from "@/app/mini/FollowButton";
import { NO_CASTS_COPY, NOT_FOUND_COPY, resolveTagNotFound, TagNotFound, TagNotFoundView } from "@/app/mini/TagNotFound";
import { createMiniApiClient, createMiniAuthSource, type MiniApiClient } from "@/lib/mini/api-client";
import type { FollowView } from "@/lib/mini/follows";

const TAG = { display: "Base", machineName: "base" };
const ready = (followed: boolean, message: string | null = null): FollowView => ({
  kind: "ready",
  followed,
  pending: false,
  display: followed ? "Base" : null,
  message,
});

function client(respond: () => Response, inFarcaster = true): { client: MiniApiClient; methods: string[] } {
  const methods: string[] = [];
  const auth = createMiniAuthSource();
  auth.set(inFarcaster ? { getToken: () => Promise.resolve({ token: "t" }) } : null);
  return {
    methods,
    client: createMiniApiClient({
      auth,
      fetch: (_path, init) => {
        methods.push(init.method ?? "GET");
        return Promise.resolve(respond());
      },
    }),
  };
}

const list = (tags: string[]) =>
  new Response(JSON.stringify({ follows: tags.map((t) => ({ tag: t.toLowerCase(), display: t, followedAt: "x" })), count: tags.length, limit: 100 }));

describe("FollowButtonView", () => {
  it("while unknown: a disabled, busy button, never a guessed state", () => {
    const html = renderToStaticMarkup(<FollowButtonView view={{ kind: "checking" }} tag={TAG} />);
    expect(html).toMatch(/<button[^>]*disabled=""/);
    expect(html).toContain('aria-busy="true"');
  });

  it("the SSR render of FollowButton is the unknown state: nothing has been read or sent", () => {
    const { client: c, methods } = client(() => list([]));
    const html = renderToStaticMarkup(<FollowButton tag={TAG} client={c} />);
    expect(html).toMatch(/<button[^>]*disabled=""/);
    expect(methods).toEqual([]);
  });

  it("not followed: Follow; followed: Unfollow; both enabled and named for the tag", () => {
    const follow = renderToStaticMarkup(<FollowButtonView view={ready(false)} tag={TAG} />);
    expect(follow).toContain(">Follow</button>");
    expect(follow).toContain('aria-label="Follow #Base"');
    expect(follow).not.toContain("disabled");
    const unfollow = renderToStaticMarkup(<FollowButtonView view={ready(true)} tag={TAG} />);
    expect(unfollow).toContain(">Unfollow</button>");
    expect(unfollow).toContain('aria-label="Unfollow #Base"');
  });

  it("a failure message is in a polite live region", () => {
    const html = renderToStaticMarkup(<FollowButtonView view={ready(false, "Too many requests.")} tag={TAG} />);
    expect(html).toContain('role="status" aria-live="polite">Too many requests.</p>');
  });

  it("outside Farcaster: a short note, no button", () => {
    const html = renderToStaticMarkup(<FollowButtonView view={{ kind: "outside" }} tag={TAG} />);
    expect(html).toContain(OUTSIDE_COPY);
    expect(html).not.toContain("<button");
  });
});

describe("'No casts yet' for a followed tag with no records", () => {
  it("followed: 'No casts yet' with the unfollow button, from one GET", async () => {
    const { client: c, methods } = client(() => list(["Base"]));
    const state = await resolveTagNotFound(c, TAG);
    expect(state.kind).toBe("no_casts");
    expect(methods).toEqual(["GET"]);
    const html = renderToStaticMarkup(<TagNotFoundView state={state} />);
    expect(html).toContain("#Base</h1>");
    expect(html).toContain(NO_CASTS_COPY);
    expect(html).toContain(">Unfollow</button>");
    expect(html).not.toContain(NOT_FOUND_COPY);
  });

  it("not followed: the plain not-found, no button", async () => {
    const { client: c, methods } = client(() => list(["Other"]));
    const state = await resolveTagNotFound(c, TAG);
    expect(state).toEqual({ kind: "not_found" });
    expect(methods).toEqual(["GET"]);
    const html = renderToStaticMarkup(<TagNotFoundView state={state} />);
    expect(html).toContain(NOT_FOUND_COPY);
    expect(html).not.toContain(NO_CASTS_COPY);
    expect(html).not.toContain("<button");
  });

  it("outside Farcaster, or the follow list unavailable: the plain not-found", async () => {
    expect(await resolveTagNotFound(client(() => list(["Base"]), false).client, TAG)).toEqual({ kind: "not_found" });
    const down = client(() => new Response(JSON.stringify({ error: { code: "unavailable", message: "x" } }), { status: 503 }));
    expect(await resolveTagNotFound(down.client, TAG)).toEqual({ kind: "not_found" });
  });

  it("an invalid name or a cursor (notFoundTag null): no request", async () => {
    const { client: c, methods } = client(() => list(["Base"]));
    expect(await resolveTagNotFound(c, null)).toEqual({ kind: "not_found" });
    expect(methods).toEqual([]);
  });

  it("first render: checking for a valid tag path, the plain not-found at once otherwise", () => {
    const { client: c } = client(() => list([]));
    nav.pathname = "/mini/tag/base";
    const checking = renderToStaticMarkup(<TagNotFound client={c} />);
    expect(checking).toContain('aria-busy="true"');
    expect(checking).not.toContain(NOT_FOUND_COPY);
    nav.pathname = "/mini/tag/1234";
    expect(renderToStaticMarkup(<TagNotFound client={c} />)).toContain(NOT_FOUND_COPY);
  });
});
