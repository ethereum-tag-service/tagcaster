import { describe, expect, it, vi } from "vitest";
import { createMiniApiClient, createMiniAuthSource } from "@/lib/mini/api-client";
import {
  beginToggle,
  followKey,
  loadFollowView,
  notFoundTag,
  sendToggle,
  settleToggle,
  type FollowView,
} from "@/lib/mini/follows";

const LIST = {
  follows: [{ tag: "base", display: "Base", followedAt: "2026-12-29T00:00:00.000Z" }],
  count: 1,
  limit: 100,
};

/** A client over a fake fetch that records each call's method and path. */
function fakeClient(respond: (method: string, path: string) => Response, inFarcaster = true) {
  const calls: { method: string; path: string; body?: string }[] = [];
  const auth = createMiniAuthSource();
  auth.set(inFarcaster ? { getToken: () => Promise.resolve({ token: "t" }) } : null);
  const fetch = vi.fn((path: string, init: RequestInit) => {
    const method = init.method ?? "GET";
    calls.push({ method, path, body: typeof init.body === "string" ? init.body : undefined });
    return Promise.resolve(respond(method, path));
  });
  return { client: createMiniApiClient({ auth, fetch }), calls, fetch };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

type Ready = Extract<FollowView, { kind: "ready" }>;
const ready = (followed: boolean): Ready => ({ kind: "ready", followed, pending: false, display: null, message: null });

describe("followKey", () => {
  it("folds ASCII case only and drops the #, as ETS machine names do", () => {
    expect(followKey("#Base")).toBe("base");
    expect(followKey(" BASE ")).toBe("base");
    expect(followKey("Âmnhạc")).toBe("Âmnhạc");
  });
});

describe("loadFollowView (what runs after the page is shown)", () => {
  it("reads the list with GET only: opening a page never follows", async () => {
    const { client, calls } = fakeClient(() => json(200, { ...LIST, follows: [] }));
    expect(await loadFollowView(client, "Base")).toEqual(ready(false));
    expect(calls).toEqual([{ method: "GET", path: "/api/follows", body: undefined }]);
  });

  it("a followed tag is matched by machine name, whatever its case", async () => {
    const { client } = fakeClient(() => json(200, LIST));
    expect(await loadFollowView(client, "BASE")).toEqual({ ...ready(true), display: "Base" });
  });

  it("outside Farcaster: no request, the 'outside' state", async () => {
    const { client, fetch } = fakeClient(() => json(200, LIST), false);
    expect(await loadFollowView(client, "base")).toEqual({ kind: "outside" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("a failed read is 'unavailable' with the API's message, never a guessed state", async () => {
    const { client } = fakeClient(() => json(503, { error: { code: "unavailable", message: "Follows are unavailable right now." } }));
    expect(await loadFollowView(client, "base")).toEqual({ kind: "unavailable", message: "Follows are unavailable right now." });
  });

  it("after a tap (tagcaster-88r.52), a failed read keeps the sign-in state with the message, so the button tries again", async () => {
    for (const [status, code] of [
      [503, "unavailable"],
      [429, "rate_limited"],
    ] as const) {
      const { client, calls } = fakeClient(() => json(status, { error: { code, message: `${code} message` } }));
      expect(await loadFollowView(client, "base", { tap: true })).toEqual({ ...ready(false), message: `${code} message`, signedOut: true });
      expect(calls).toEqual([{ method: "GET", path: "/api/follows", body: undefined }]);
    }
    const { client: outside } = fakeClient(() => json(200, LIST), false);
    expect(await loadFollowView(outside, "base", { tap: true })).toEqual({ kind: "outside" });
  });
});

describe("toggle: optimistic, reverted with a message on failure", () => {
  it("a click flips the view at once and names the request", () => {
    expect(beginToggle(ready(false))).toEqual({ next: { ...ready(true), pending: true }, action: "follow" });
    expect(beginToggle(ready(true))).toEqual({ next: { ...ready(false), pending: true }, action: "unfollow" });
  });

  it("no click while unknown, outside Farcaster or a request is in flight", () => {
    expect(beginToggle({ kind: "checking" })).toBeNull();
    expect(beginToggle({ kind: "outside" })).toBeNull();
    expect(beginToggle({ kind: "unavailable", message: "x" })).toBeNull();
    expect(beginToggle({ ...ready(true), pending: true })).toBeNull();
  });

  it("success keeps the new state", async () => {
    const { client, calls } = fakeClient(() => json(201, { follow: { tag: "base", display: "Base" }, added: true, firstFollow: true }));
    const started = beginToggle(ready(false))!;
    const result = await sendToggle(client, started.action, { display: "Base", machineName: "base" });
    expect(settleToggle(started.next, started.action, result)).toEqual(ready(true));
    expect(calls).toEqual([{ method: "POST", path: "/api/follows", body: '{"tag":"#Base"}' }]);
  });

  it("failure reverts and shows the API's message (limit reached)", async () => {
    const message = "You can follow up to 100 tags. Unfollow one to follow another.";
    const { client } = fakeClient(() => json(409, { error: { code: "limit_reached", message } }));
    const started = beginToggle(ready(false))!;
    expect(started.next).toMatchObject({ followed: true });
    const result = await sendToggle(client, started.action, { display: "Base", machineName: "base" });
    expect(settleToggle(started.next, started.action, result)).toEqual({ ...ready(false), message });
  });

  it("a failed unfollow (rate limited) goes back to followed", async () => {
    const message = "Too many requests. Try again in a minute.";
    const { client, calls } = fakeClient(() => json(429, { error: { code: "rate_limited", message } }));
    const started = beginToggle(ready(true))!;
    const result = await sendToggle(client, started.action, { display: "Âmnhạc", machineName: "Âmnhạc" });
    expect(settleToggle(started.next, started.action, result)).toEqual({ ...ready(true), message });
    expect(calls[0]).toMatchObject({ method: "DELETE", path: `/api/follows/${encodeURIComponent("Âmnhạc")}` });
  });

  it("the next click clears the last message", () => {
    expect(beginToggle({ ...ready(false), message: "old" })?.next).toMatchObject({ message: null });
  });
});

describe("notFoundTag", () => {
  it("a slim tag path with a valid hashtag and no cursor", () => {
    expect(notFoundTag("/mini/tag/Base", "")).toEqual({ display: "Base", machineName: "base" });
    expect(notFoundTag(`/mini/tag/${encodeURIComponent("Âmnhạc")}`, "")).toEqual({ display: "Âmnhạc", machineName: "Âmnhạc" });
  });

  it("anything else is a plain not-found", () => {
    expect(notFoundTag("/mini/tag/base", "?cursor=bad")).toBeNull();
    expect(notFoundTag("/mini/tag/1234", "")).toBeNull();
    expect(notFoundTag("/mini/tag/a%20b", "")).toBeNull();
    expect(notFoundTag(`/mini/tag/${"x".repeat(40)}`, "")).toBeNull();
    expect(notFoundTag("/tag/base", "")).toBeNull();
    expect(notFoundTag("/mini/tag/base/extra", "")).toBeNull();
    expect(notFoundTag("/mini/tag/%E0%A4%A", "")).toBeNull();
  });
});
