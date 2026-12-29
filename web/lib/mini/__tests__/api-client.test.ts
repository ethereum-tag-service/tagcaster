import { describe, expect, it, vi } from "vitest";
import {
  CLIENT_MESSAGES,
  createMiniApiClient,
  createMiniAuthSource,
  REQUEST_TIMEOUT_MS,
  SIGN_IN_TIMEOUT_MS,
  type MiniAuth,
} from "@/lib/mini/api-client";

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

  it("a getToken that never settles ends as 'timeout' after SIGN_IN_TIMEOUT_MS, with no request", async () => {
    vi.useFakeTimers();
    try {
      const fetch = vi.fn();
      const client = createMiniApiClient({ auth: auth(() => new Promise(() => {})), fetch });
      const pending = client.request("/api/follows");
      await vi.advanceTimersByTimeAsync(SIGN_IN_TIMEOUT_MS);
      expect(await pending).toMatchObject({ ok: false, code: "timeout" });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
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
