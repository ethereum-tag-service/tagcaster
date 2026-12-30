import { describe, expect, it, vi } from "vitest";
import {
  CLIENT_MESSAGES,
  createMiniApiClient,
  createMiniAuthSource,
  REQUEST_TIMEOUT_MS,
  SIGN_IN_TIMEOUT_MS,
  WEB_SIGN_IN_TIMEOUT_MS,
  type MiniAuth,
} from "@/lib/mini/api-client";
import { hostIsWeb } from "@/lib/mini/bridge";

const TOKEN = "header.payload.signature";

function auth(getToken: MiniAuth["getToken"] = () => Promise.resolve({ token: TOKEN })) {
  const source = createMiniAuthSource();
  source.set({ getToken });
  return source;
}

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("createMiniAuthSource", () => {
  it("stays pending until MiniAppSdk decides, then resolves; a later set replaces it", async () => {
    const source = createMiniAuthSource();
    let resolved: unknown = "pending";
    void source.get().then((value) => (resolved = value));
    await Promise.resolve();
    expect(resolved).toBe("pending");
    source.set(null);
    await Promise.resolve();
    expect(resolved).toBeNull();
    const handle = { getToken: () => Promise.resolve({ token: TOKEN }) };
    source.set(handle);
    expect(await source.get()).toBe(handle);
  });
});

describe("createMiniApiClient", () => {
  it("sends the Quick Auth token as a Bearer header, JSON body, no cookies", async () => {
    const fetch = vi.fn<(input: string, init: RequestInit) => Promise<Response>>(() => Promise.resolve(jsonResponse(201, { added: true })));
    const client = createMiniApiClient({ auth: auth(), fetch });
    const result = await client.request("/api/follows", { method: "POST", body: { tag: "#Base" } });
    expect(result).toEqual({ ok: true, status: 201, data: { added: true } });
    const [path, init] = fetch.mock.calls[0];
    expect(path).toBe("/api/follows");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("omit");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(init.body).toBe('{"tag":"#Base"}');
  });

  it("outside Farcaster: no request, a short message", async () => {
    const source = createMiniAuthSource();
    source.set(null);
    const fetch = vi.fn();
    const client = createMiniApiClient({ auth: source, fetch });
    expect(await client.available()).toBe(false);
    expect(await client.request("/api/follows")).toEqual({
      ok: false,
      status: 0,
      code: "outside_farcaster",
      message: CLIENT_MESSAGES.outside_farcaster,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("a sign-in the person declines is a failure, not a throw", async () => {
    const fetch = vi.fn();
    const client = createMiniApiClient({ auth: auth(() => Promise.reject(new Error("rejected_by_user"))), fetch });
    expect(await client.available()).toBe(true);
    const result = await client.request("/api/follows");
    expect(result).toMatchObject({ ok: false, code: "sign_in_failed" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("passes the API's error code and message through", async () => {
    const fetch = vi.fn(() =>
      Promise.resolve(jsonResponse(409, { error: { code: "limit_reached", message: "You can follow up to 100 tags." } })),
    );
    const client = createMiniApiClient({ auth: auth(), fetch });
    expect(await client.request("/api/follows", { method: "POST", body: { tag: "#x" } })).toEqual({
      ok: false,
      status: 409,
      code: "limit_reached",
      message: "You can follow up to 100 tags.",
    });
  });

  it("a fetch that never settles ends as 'timeout' after REQUEST_TIMEOUT_MS, and the request is aborted", async () => {
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      const client = createMiniApiClient({
        auth: auth(),
        fetch: (_path, init) => {
          signal = init.signal ?? undefined;
          return new Promise<Response>(() => {});
        },
      });
      const pending = client.request("/api/follows", { method: "POST", body: { tag: "#Base" } });
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
      expect(signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toEqual({ ok: false, status: 0, code: "timeout", message: CLIENT_MESSAGES.timeout });
      expect(signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a body that never arrives also ends as 'timeout'", async () => {
    vi.useFakeTimers();
    try {
      const stalled = { ok: true, status: 200, json: () => new Promise(() => {}) } as unknown as Response;
      const client = createMiniApiClient({ auth: auth(), fetch: () => Promise.resolve(stalled) });
      const pending = client.request("/api/follows");
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
      expect(await pending).toMatchObject({ ok: false, code: "timeout" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("a getToken that never settles ends as a failed sign-in after SIGN_IN_TIMEOUT_MS, with no request", async () => {
    vi.useFakeTimers();
    try {
      const fetch = vi.fn();
      const client = createMiniApiClient({ auth: auth(() => new Promise(() => {})), fetch });
      const pending = client.request("/api/follows");
      await vi.advanceTimersByTimeAsync(SIGN_IN_TIMEOUT_MS);
      // tagcaster-88r.51: the sign-in failure message, not "Tagcaster took too long".
      expect(await pending).toEqual({ ok: false, status: 0, code: "sign_in_failed", message: CLIENT_MESSAGES.sign_in_failed });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a token already in memory is used without calling getToken", async () => {
    const getToken = vi.fn(() => Promise.resolve({ token: "fresh" }));
    const source = createMiniAuthSource();
    source.set({ getToken, token: TOKEN, web: true });
    const fetch = vi.fn<(input: string, init: RequestInit) => Promise<Response>>(() => Promise.resolve(jsonResponse(200, { follows: [] })));
    const client = createMiniApiClient({ auth: source, fetch });
    expect(await client.request("/api/follows")).toMatchObject({ ok: true });
    expect(getToken).not.toHaveBeenCalled();
    expect((fetch.mock.calls[0][1].headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("a network error or a body that is not the API's is a generic failure that never carries the token", async () => {
    const offline = createMiniApiClient({ auth: auth(), fetch: () => Promise.reject(new TypeError("Failed to fetch")) });
    const down = await offline.request("/api/follows");
    expect(down).toMatchObject({ ok: false, code: "network" });
    const html = createMiniApiClient({
      auth: auth(),
      fetch: () => Promise.resolve(new Response("<html>502</html>", { status: 502 })),
    });
    const bad = await html.request("/api/follows");
    expect(bad).toMatchObject({ ok: false, status: 502, code: "bad_response" });
    expect(JSON.stringify([down, bad])).not.toContain(TOKEN);
  });
});

describe("Farcaster web: sign-in only after a tap (tagcaster-88r.51)", () => {
  function web(getToken: MiniAuth["getToken"]) {
    const state: { token?: string } = {};
    const source = createMiniAuthSource();
    // As the SDK: getToken keeps the token in memory, and `token` reads it without asking.
    source.set({
      getToken: () =>
        getToken().then((got) => {
          state.token = got.token;
          return got;
        }),
      get token() {
        return state.token;
      },
      web: true,
    });
    return { source, state };
  }
  const ok: (path?: string, init?: RequestInit) => Promise<Response> = () => Promise.resolve(jsonResponse(200, { follows: [] }));

  it("without a tap and with no token in memory: 'sign_in_needed', no getToken, no request", async () => {
    const getToken = vi.fn(() => Promise.resolve({ token: TOKEN }));
    const fetch = vi.fn(ok);
    const client = createMiniApiClient({ auth: web(getToken).source, fetch });
    for (const method of ["GET", "POST", "DELETE"] as const) {
      expect(await client.request("/api/follows", { method })).toEqual({
        ok: false,
        status: 0,
        code: "sign_in_needed",
        message: CLIENT_MESSAGES.sign_in_needed,
      });
    }
    expect(getToken).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("a tap signs in; later requests without a tap use the token in memory", async () => {
    const getToken = vi.fn(() => Promise.resolve({ token: TOKEN }));
    const fetch = vi.fn(ok);
    const client = createMiniApiClient({ auth: web(getToken).source, fetch });
    expect(await client.request("/api/follows", { method: "POST", body: { tag: "#Base" }, tap: true })).toMatchObject({ ok: true });
    expect(await client.request("/api/following")).toMatchObject({ ok: true });
    expect(getToken).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("a token that expires mid-visit: back to 'sign_in_needed' without a tap", async () => {
    const getToken = vi.fn(() => Promise.resolve({ token: TOKEN }));
    const { source, state } = web(getToken);
    const client = createMiniApiClient({ auth: source, fetch: vi.fn(ok) });
    await client.request("/api/follows", { tap: true });
    state.token = undefined;
    expect(await client.request("/api/following?cursor=x")).toMatchObject({ code: "sign_in_needed" });
    expect(getToken).toHaveBeenCalledTimes(1);
  });

  it("one sign-in at a time: taps while one is out share it; one getToken", async () => {
    let approve: (value: { token: string }) => void = () => {};
    const getToken = vi.fn(() => new Promise<{ token: string }>((resolve) => (approve = resolve)));
    const fetch = vi.fn(ok);
    const client = createMiniApiClient({ auth: web(getToken).source, fetch });
    const first = client.request("/api/follows", { method: "POST", body: { tag: "#a" }, tap: true });
    const second = client.request("/api/follows", { method: "POST", body: { tag: "#b" }, tap: true });
    await vi.waitFor(() => expect(getToken).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    approve({ token: TOKEN });
    expect(await first).toMatchObject({ ok: true });
    expect(await second).toMatchObject({ ok: true });
    expect(getToken).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls.map((c) => c[1]?.body)).toEqual(['{"tag":"#a"}', '{"tag":"#b"}']);
  });

  it("a tapped web sign-in waits WEB_SIGN_IN_TIMEOUT_MS (about 2 minutes), then fails; a late approval is used on the next tap without a new prompt", async () => {
    vi.useFakeTimers();
    try {
      expect(WEB_SIGN_IN_TIMEOUT_MS).toBe(120_000);
      let approve: (value: { token: string }) => void = () => {};
      const getToken = vi.fn(() => new Promise<{ token: string }>((resolve) => (approve = resolve)));
      const fetch = vi.fn(ok);
      const client = createMiniApiClient({ auth: web(getToken).source, fetch });
      const pending = client.request("/api/follows", { method: "POST", body: { tag: "#a" }, tap: true });
      await vi.advanceTimersByTimeAsync(SIGN_IN_TIMEOUT_MS);
      let settled = false;
      void pending.then(() => (settled = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(WEB_SIGN_IN_TIMEOUT_MS - SIGN_IN_TIMEOUT_MS);
      expect(await pending).toMatchObject({ code: "sign_in_failed" });
      expect(fetch).not.toHaveBeenCalled();
      // A tap while the first prompt is still open: no second getToken.
      const again = client.request("/api/follows", { method: "POST", body: { tag: "#a" }, tap: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(getToken).toHaveBeenCalledTimes(1);
      // The person approves late: the follow is sent once, for the tap still waiting.
      approve({ token: TOKEN });
      expect(await again).toMatchObject({ ok: true });
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("mobile (no `web`): may ask without a tap, as before", async () => {
    const getToken = vi.fn(() => Promise.resolve({ token: TOKEN }));
    const client = createMiniApiClient({ auth: auth(getToken), fetch: vi.fn(ok) });
    expect(await client.request("/api/following")).toMatchObject({ ok: true });
    expect(getToken).toHaveBeenCalledTimes(1);
  });
});

describe("hostIsWeb: web or mobile from the untrusted context", () => {
  it("platformType decides; without it, an iframe without a React Native webview is web", () => {
    expect(hostIsWeb({ client: { platformType: "web" } }, true)).toBe(true);
    expect(hostIsWeb({ client: { platformType: "mobile" } }, false)).toBe(false);
    expect(hostIsWeb({ client: {} }, false)).toBe(true);
    expect(hostIsWeb(undefined, false)).toBe(true);
    expect(hostIsWeb({ client: { platformType: "tv" } }, true)).toBe(false);
    expect(hostIsWeb(null, true)).toBe(false);
  });
});
