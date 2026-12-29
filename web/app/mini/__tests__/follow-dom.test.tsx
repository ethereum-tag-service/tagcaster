// @vitest-environment happy-dom
//
// The follow button and the tag not-found mounted in a DOM: effects run and clicks are real React events.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ pathname: "/mini/tag/base" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));

import { FollowButton } from "@/app/mini/FollowButton";
import { NO_CASTS_COPY, NOT_FOUND_COPY, TagNotFound } from "@/app/mini/TagNotFound";
import { createMiniApiClient, createMiniAuthSource } from "@/lib/mini/api-client";

const TAG = { display: "Base", machineName: "base" };

type Call = { method: string; path: string; respond: (status: number, body: unknown) => void };

/** A client whose GET answers with `followed` tags at once; POST and DELETE wait until the test answers them. */
function fakeApi(followed: string[]) {
  const calls: Call[] = [];
  const auth = createMiniAuthSource();
  auth.set({ getToken: () => Promise.resolve({ token: "t" }) });
  const client = createMiniApiClient({
    auth,
    fetch: (path, init) =>
      new Promise<Response>((resolve) => {
        const method = init.method ?? "GET";
        const respond = (status: number, body: unknown) => resolve(new Response(JSON.stringify(body), { status }));
        calls.push({ method, path, respond });
        if (method === "GET") {
          respond(200, {
            follows: followed.map((t) => ({ tag: t.toLowerCase(), display: t, followedAt: "2026-12-29T00:00:00.000Z" })),
            count: followed.length,
            limit: 100,
          });
        }
      }),
  });
  const writes = () => calls.filter((c) => c.method !== "GET");
  return { client, calls, writes };
}

const button = () => screen.getByRole("button");
const status = () => screen.getByRole("status");

/**
 * Waits until the follow list has loaded: the button is enabled with `label`. The label alone is not enough: while
 * the list loads the disabled button also reads "Follow", and a click on it is (rightly) ignored.
 */
async function loaded(label: "Follow" | "Unfollow") {
  await waitFor(() => {
    expect(button()).toHaveProperty("disabled", false);
    expect(button().textContent).toBe(label);
  });
}

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("FollowButton (mounted)", () => {
  it("mounting sends only the GET, also under StrictMode's double effects", async () => {
    const api = fakeApi([]);
    render(
      <StrictMode>
        <FollowButton tag={TAG} client={api.client} />
      </StrictMode>,
    );
    expect(button()).toHaveProperty("disabled", true);
    await waitFor(() => expect(button()).toHaveProperty("disabled", false));
    expect(button().textContent).toBe("Follow");
    expect(api.calls.length).toBeGreaterThan(0);
    expect(api.calls.every((c) => c.method === "GET" && c.path === "/api/follows")).toBe(true);
    // Nothing is written later either.
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(api.writes()).toEqual([]);
  });

  it("a click flips the label at once, sends POST, and on failure reverts with the API's message", async () => {
    const api = fakeApi([]);
    render(<FollowButton tag={TAG} client={api.client} />);
    await loaded("Follow");

    fireEvent.click(button());
    expect(button().textContent).toBe("Unfollow");
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    expect(api.writes()[0]).toMatchObject({ method: "POST", path: "/api/follows" });

    const message = "You can follow up to 100 tags. Unfollow one to follow another.";
    await act(async () => api.writes()[0].respond(409, { error: { code: "limit_reached", message } }));
    await loaded("Follow");
    expect(status().textContent).toBe(message);
    expect(status().getAttribute("aria-live")).toBe("polite");
  });

  it("a successful unfollow (DELETE) keeps the new state and shows no message", async () => {
    const api = fakeApi(["Base"]);
    render(<FollowButton tag={TAG} client={api.client} />);
    await loaded("Unfollow");

    fireEvent.click(button());
    expect(button().textContent).toBe("Follow");
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    expect(api.writes()[0]).toMatchObject({ method: "DELETE", path: "/api/follows/base" });
    await act(async () => api.writes()[0].respond(200, { tag: "base", removed: true }));
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(button().textContent).toBe("Follow");
    expect(status().textContent).toBe("");
  });

  it("clicks while a request is in flight are ignored", async () => {
    const api = fakeApi([]);
    render(<FollowButton tag={TAG} client={api.client} />);
    await loaded("Follow");

    fireEvent.click(button());
    fireEvent.click(button());
    fireEvent.click(button());
    expect(button().textContent).toBe("Unfollow");
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(api.writes()).toHaveLength(1);
    expect(button().getAttribute("aria-busy")).toBe("true");

    await act(async () => api.writes()[0].respond(201, { follow: { tag: "base", display: "Base" }, added: true, firstFollow: true }));
    await waitFor(() => expect(button().getAttribute("aria-busy")).toBeNull());
    expect(button().textContent).toBe("Unfollow");
  });
});

describe("TagNotFound (mounted)", () => {
  it("a followed tag without a cursor: 'No casts yet' with the unfollow button", async () => {
    nav.pathname = "/mini/tag/base";
    window.history.replaceState(null, "", "/mini/tag/base");
    const api = fakeApi(["Base"]);
    render(<TagNotFound client={api.client} />);
    await waitFor(() => expect(screen.getByText(NO_CASTS_COPY)).toBeTruthy());
    expect(button().textContent).toBe("Unfollow");
    expect(api.writes()).toEqual([]);
  });

  it("with a cursor in the URL it never shows 'No casts yet', even for a followed tag", async () => {
    nav.pathname = "/mini/tag/base";
    window.history.replaceState(null, "", "/mini/tag/base?cursor=abc");
    const api = fakeApi(["Base"]);
    render(<TagNotFound client={api.client} />);
    await waitFor(() => expect(screen.getByText(NOT_FOUND_COPY)).toBeTruthy());
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.queryByText(NO_CASTS_COPY)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(api.calls).toEqual([]);
  });

  it("a tag the person does not follow: the plain not-found", async () => {
    nav.pathname = "/mini/tag/base";
    window.history.replaceState(null, "", "/mini/tag/base");
    const api = fakeApi(["Other"]);
    render(<TagNotFound client={api.client} />);
    await waitFor(() => expect(screen.getByText(NOT_FOUND_COPY)).toBeTruthy());
    expect(screen.queryByText(NO_CASTS_COPY)).toBeNull();
    expect(api.writes()).toEqual([]);
  });
});
