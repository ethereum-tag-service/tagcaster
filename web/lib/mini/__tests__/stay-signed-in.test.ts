import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CLIENT_MESSAGES,
  createMiniApiClient,
  createMiniAuthSource,
  REQUEST_TIMEOUT_MS,
  SESSION_PATH,
  type MiniAuth,
} from "@/lib/mini/api-client";
import { deleteMyData } from "@/lib/mini/delete-data";
import { createSessionStore, SESSION_STORAGE_KEY, type SessionStore } from "@/lib/mini/session-store";

// tagcaster-88r.52: the session token on Farcaster web, from sign-in to "delete my data". A fake server issues and
// revokes sessions; a Map stands in for localStorage, so two clients on one store are two tabs of one browser.

const DAY = 86_400_000;

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => void map.delete(key),
    setItem: (key: string, value: string) => void map.set(key, String(value)),
  } as Storage;
}

function throwingStorage(): Storage {
  const fail = () => {
    throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
  };
  return { length: 0, clear: fail, getItem: fail, key: fail, removeItem: fail, setItem: fail } as unknown as Storage;
}

const sessionToken = (n: number) => `tcs_${String(n).padStart(43, "0")}`;

type Deferred = { promise: Promise<void>; release: () => void };
function deferred(): Deferred {
  let release = () => {};
  const promise = new Promise<void>((r) => (release = r));
  return { promise, release };
}

/**
 * The API as the mini app sees it. JWTs are "jwt-<fid>-<n>" and always valid (unless `refuseJwts`); session tokens are
 * the ones it issued and has not revoked. `sessionAnswer` changes what POST /api/session does.
 */
function fakeServer() {
  const sessions = new Map<string, number>();
  // Issued tokens start at 100, apart from the ones tests store by hand.
  let issued = 100;
  const server = {
    sessions,
    calls: [] as { path: string; method: string; bearer: string; credentials?: string }[],
    sessionAnswer: "ok" as "ok" | "503" | "network" | "garbled" | "hang" | "other_fid",
    holdSession: null as Deferred | null,
    down: false,
    refuseJwts: false,
    fetch: vi.fn(async (path: string, init: RequestInit): Promise<Response> => {
      const bearer = String((init.headers as Record<string, string>).Authorization ?? "").replace(/^Bearer /, "");
      const method = init.method ?? "GET";
      server.calls.push({ path, method, bearer, credentials: init.credentials });
      const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
      const unauthenticated = () => json(401, { error: { code: "unauthenticated", message: "Sign in with Farcaster." } });
      if (path === SESSION_PATH) {
        if (server.holdSession) await server.holdSession.promise;
        if (bearer.startsWith("tcs_")) return unauthenticated();
        const fid = Number(/^jwt-(\d+)-/.exec(bearer)?.[1]);
        if (!fid || server.refuseJwts) return unauthenticated();
        if (server.sessionAnswer === "503") return json(503, { error: { code: "unavailable", message: "Down." } });
        if (server.sessionAnswer === "network") throw new TypeError("Failed to fetch");
        if (server.sessionAnswer === "garbled") return json(201, { token: "nope", fid, expiresAt: "soon" });
        if (server.sessionAnswer === "hang") return new Promise<Response>(() => {});
        const token = sessionToken(++issued);
        sessions.set(token, fid);
        const answerFid = server.sessionAnswer === "other_fid" ? fid + 1 : fid;
        return json(201, { token, fid: answerFid, expiresAt: new Date(Date.now() + 30 * DAY).toISOString() });
      }
      let fid: number | undefined;
      if (bearer.startsWith("tcs_")) fid = sessions.get(bearer);
      else if (!server.refuseJwts) fid = Number(/^jwt-(\d+)-/.exec(bearer)?.[1]) || undefined;
      if (server.down) return json(503, { error: { code: "unavailable", message: "Down." } });
      if (!fid) return unauthenticated();
      if (path === "/api/me/data" && method === "DELETE") {
        for (const [token, owner] of sessions) if (owner === fid) sessions.delete(token);
        return json(200, { deleted: { follows: 0, events: 0 } });
      }
      return json(200, { follows: [], fid });
    }),
  };
  return server;
}

type Server = ReturnType<typeof fakeServer>;

/**
 * A Farcaster web handle as MiniAppSdk builds it: getToken keeps the JWT in memory (as the SDK), `token` reads it.
 * `approve`: getToken waits until the test calls the returned approve().
 */
function webHandle({
  fid,
  reported = fid,
  manual = false,
  web = true,
}: {
  fid: number;
  /** The fid the context reports; "none": the context has none. */
  reported?: number | "none";
  manual?: boolean;
  web?: boolean;
}) {
  const state: { token?: string; approvals: (() => void)[] } = { approvals: [] };
  let n = 0;
  const getToken = vi.fn(
    () =>
      new Promise<{ token: string }>((resolve) => {
        const give = () => {
          state.token = `jwt-${fid}-${++n}`;
          resolve({ token: state.token });
        };
        if (manual) state.approvals.push(give);
        else give();
      }),
  );
  const handle: MiniAuth = {
    getToken,
    get token() {
      return state.token;
    },
    web,
    fid: reported === "none" ? undefined : reported,
  };
  const source = createMiniAuthSource();
  source.set(handle);
  return { source, state, getToken, approve: () => state.approvals.shift()?.() };
}

function tab(server: Server, store: SessionStore, handle: ReturnType<typeof webHandle>) {
  return createMiniApiClient({ auth: handle.source, fetch: server.fetch, store });
}

const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  vi.useRealTimers();
});

describe("session store (localStorage, guarded)", () => {
  it("writes one key with token, fid and expiry, and reads it back", () => {
    const storage = memoryStorage();
    const store = createSessionStore({ storage: () => storage });
    const session = { token: sessionToken(1), fid: 42, expiresAt: Date.now() + DAY };
    expect(store.write(session)).toBe(true);
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY) ?? "null")).toEqual(session);
    expect(store.read()).toEqual(session);
    expect(storage.length).toBe(1);
  });

  it.each([
    ["not JSON", "{"],
    ["a JWT, not a session token", JSON.stringify({ token: "a.b.c", fid: 42, expiresAt: Date.now() + DAY })],
    ["no fid", JSON.stringify({ token: sessionToken(1), expiresAt: Date.now() + DAY })],
    ["a fid that is not one", JSON.stringify({ token: sessionToken(1), fid: -1, expiresAt: Date.now() + DAY })],
    ["an expiry that is not a number", JSON.stringify({ token: sessionToken(1), fid: 42, expiresAt: "2027-01-29" })],
    ["null", "null"],
  ])("reads %s as no session, and removes it", (_label, raw) => {
    const storage = memoryStorage();
    storage.setItem(SESSION_STORAGE_KEY, raw);
    expect(createSessionStore({ storage: () => storage }).read()).toBeNull();
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it("expiry boundary by this browser's clock: usable 1 ms before, gone at expiresAt (and removed)", () => {
    const storage = memoryStorage();
    let now = 1_000_000;
    const store = createSessionStore({ storage: () => storage, now: () => now });
    store.write({ token: sessionToken(1), fid: 42, expiresAt: 1_000_001 });
    expect(store.read()?.fid).toBe(42);
    now = 1_000_001;
    expect(store.read()).toBeNull();
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it("forget(token) removes only that token: a session another tab stored in its place stays", () => {
    const storage = memoryStorage();
    const store = createSessionStore({ storage: () => storage });
    store.write({ token: sessionToken(2), fid: 42, expiresAt: Date.now() + DAY });
    store.forget(sessionToken(1));
    expect(store.read()?.token).toBe(sessionToken(2));
    store.forget(sessionToken(2));
    expect(store.read()).toBeNull();
    store.write({ token: sessionToken(3), fid: 42, expiresAt: Date.now() + DAY });
    store.forget();
    expect(store.read()).toBeNull();
  });

  it.each([
    ["storage that throws on every call", () => throwingStorage()],
    [
      "a localStorage getter that throws (blocked)",
      () => {
        throw new DOMException("Access is denied.", "SecurityError");
      },
    ],
    ["no storage at all", () => null],
  ])("%s: no session, writes report false, nothing throws", (_label, storage) => {
    const store = createSessionStore({ storage });
    expect(store.read()).toBeNull();
    expect(store.write({ token: sessionToken(1), fid: 42, expiresAt: Date.now() + DAY })).toBe(false);
    expect(() => store.forget()).not.toThrow();
    expect(() => store.forget(sessionToken(1))).not.toThrow();
  });
});

describe("Farcaster web: stay signed in (tagcaster-88r.52)", () => {
  it("a tapped sign-in creates one session and stores it; after a reload nothing asks Farcaster again", async () => {
    const server = fakeServer();
    const storage = memoryStorage();
    const store = createSessionStore({ storage: () => storage });
    const first = webHandle({ fid: 42 });
    const client = tab(server, store, first);
    expect(await client.request("/api/follows")).toMatchObject({ code: "sign_in_needed" });
    expect(await client.request("/api/follows", { method: "POST", body: { tag: "#a" }, tap: true })).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(store.read()).not.toBeNull());
    const session = store.read();
    expect(session?.fid).toBe(42);
    expect(server.sessions.get(session?.token ?? "")).toBe(42);
    const created = server.calls.filter((c) => c.path === SESSION_PATH);
    expect(created).toEqual([{ path: SESSION_PATH, method: "POST", bearer: "jwt-42-1", credentials: "omit" }]);

    // A reload, a tag page, a reopened app: a new page with nothing in the SDK's memory.
    const reloaded = webHandle({ fid: 42 });
    const again = tab(server, store, reloaded);
    expect(await again.request("/api/following")).toMatchObject({ ok: true, data: { fid: 42 } });
    expect(await again.request("/api/follows", { method: "DELETE", tap: true })).toMatchObject({ ok: true });
    expect(reloaded.getToken).not.toHaveBeenCalled();
    expect(server.calls.at(-1)).toMatchObject({ bearer: session?.token, credentials: "omit" });
    expect(server.calls.filter((c) => c.path === SESSION_PATH)).toHaveLength(1);
  });

  it("the stored session comes before the JWT in memory", async () => {
    const server = fakeServer();
    const storage = memoryStorage();
    const kept = createSessionStore({ storage: () => storage });
    server.sessions.set(sessionToken(9), 42);
    kept.write({ token: sessionToken(9), fid: 42, expiresAt: Date.now() + DAY });
    const handle = webHandle({ fid: 42 });
    handle.state.token = "jwt-42-0";
    expect(await tab(server, kept, handle).request("/api/following")).toMatchObject({ ok: true });
    expect(server.calls.map((c) => c.bearer)).toEqual([sessionToken(9)]);
  });

  it("two first requests at once (two taps): one sign-in, one session", async () => {
    const server = fakeServer();
    const storage = memoryStorage();
    const shared = createSessionStore({ storage: () => storage });
    const handle = webHandle({ fid: 42, manual: true });
    const client = tab(server, shared, handle);
    const a = client.request("/api/follows", { method: "POST", body: { tag: "#a" }, tap: true });
    const b = client.request("/api/following", { tap: true });
    await vi.waitFor(() => expect(handle.getToken).toHaveBeenCalled());
    await flush();
    handle.approve();
    expect(await a).toMatchObject({ ok: true });
    expect(await b).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(shared.read()).not.toBeNull());
    expect(handle.getToken).toHaveBeenCalledTimes(1);
    expect(server.calls.filter((c) => c.path === SESSION_PATH)).toHaveLength(1);
    expect(server.sessions.size).toBe(1);
  });

  describe("a failure to create or store the session never fails or delays the tap", () => {
    it.each(["503", "network", "garbled", "other_fid"] as const)("POST /api/session %s: the tap succeeds, nothing is stored", async (answer) => {
      const server = fakeServer();
      server.sessionAnswer = answer;
      const storage = memoryStorage();
      const kept = createSessionStore({ storage: () => storage });
      const handle = webHandle({ fid: 42 });
      const client = tab(server, kept, handle);
      expect(await client.request("/api/follows", { method: "POST", body: { tag: "#a" }, tap: true })).toMatchObject({ ok: true });
      await vi.waitFor(() => expect(server.calls.some((c) => c.path === SESSION_PATH)).toBe(true));
      await flush();
      expect(kept.read()).toBeNull();
      // Signed in for the rest of this page (the JWT in memory), asked again after a reload.
      expect(await client.request("/api/following")).toMatchObject({ ok: true });
      expect(await tab(server, kept, webHandle({ fid: 42 })).request("/api/following")).toMatchObject({ code: "sign_in_needed" });
    });

    it("POST /api/session that never answers: the tapped request is answered at once", async () => {
      const server = fakeServer();
      server.sessionAnswer = "hang";
      const storage = memoryStorage();
      const kept = createSessionStore({ storage: () => storage });
      const client = tab(server, kept, webHandle({ fid: 42 }));
      const started = Date.now();
      expect(await client.request("/api/follows", { method: "POST", body: { tag: "#a" }, tap: true })).toMatchObject({ ok: true });
      expect(Date.now() - started).toBeLessThan(REQUEST_TIMEOUT_MS / 10);
      expect(kept.read()).toBeNull();
    });

    it("storage that throws: exactly as before sessions (sign_in_needed without a tap, sign-in on a tap)", async () => {
      const server = fakeServer();
      const store = createSessionStore({ storage: () => throwingStorage() });
      const handle = webHandle({ fid: 42 });
      const client = tab(server, store, handle);
      expect(await client.request("/api/following")).toMatchObject({ code: "sign_in_needed" });
      expect(await client.request("/api/follows", { method: "POST", body: { tag: "#a" }, tap: true })).toMatchObject({ ok: true });
      expect(await client.request("/api/following")).toMatchObject({ ok: true });
      expect(handle.getToken).toHaveBeenCalledTimes(1);
      expect(await tab(server, store, webHandle({ fid: 42 })).request("/api/following")).toMatchObject({ code: "sign_in_needed" });
    });
  });

  describe("a refused session", () => {
    function signedIn(server: Server, fid = 42) {
      const storage = memoryStorage();
      const store = createSessionStore({ storage: () => storage });
      server.sessions.set(sessionToken(1), fid);
      store.write({ token: sessionToken(1), fid, expiresAt: Date.now() + DAY });
      return { storage, store };
    }

    it("401 without a tap: forgotten, then signed out (sign_in_needed); no sign-in, no second request", async () => {
      const server = fakeServer();
      const { store } = signedIn(server);
      server.sessions.clear(); // revoked or expired on the server
      const handle = webHandle({ fid: 42 });
      expect(await tab(server, store, handle).request("/api/following")).toEqual({
        ok: false,
        status: 0,
        code: "sign_in_needed",
        message: CLIENT_MESSAGES.sign_in_needed,
      });
      expect(store.read()).toBeNull();
      expect(handle.getToken).not.toHaveBeenCalled();
      expect(server.calls).toHaveLength(1);
    });

    it("401 with a tap: forgotten, one sign-in, one retry; a new session is stored", async () => {
      const server = fakeServer();
      const { store } = signedIn(server);
      server.sessions.clear();
      const handle = webHandle({ fid: 42 });
      expect(await tab(server, store, handle).request("/api/follows", { method: "POST", body: { tag: "#a" }, tap: true })).toMatchObject({
        ok: true,
      });
      expect(handle.getToken).toHaveBeenCalledTimes(1);
      expect(server.calls.filter((c) => c.path === "/api/follows").map((c) => c.bearer)).toEqual([sessionToken(1), "jwt-42-1"]);
      await vi.waitFor(() => expect(store.read()?.token).not.toBe(undefined));
      expect(store.read()?.token).not.toBe(sessionToken(1));
    });

    it("no loops: when everything is refused, at most two requests and one sign-in, then the API's 401", async () => {
      const server = fakeServer();
      const { store } = signedIn(server);
      server.sessions.clear();
      server.refuseJwts = true;
      const handle = webHandle({ fid: 42 });
      const result = await tab(server, store, handle).request("/api/follows", { method: "POST", body: { tag: "#a" }, tap: true });
      expect(result).toMatchObject({ ok: false, status: 401, code: "unauthenticated" });
      await flush();
      expect(handle.getToken).toHaveBeenCalledTimes(1);
      expect(server.calls.filter((c) => c.path === "/api/follows")).toHaveLength(2);
      expect(store.read()).toBeNull();
    });

    it("401 forgets only the session it sent: one another tab stored meanwhile stays and is used for the retry", async () => {
      const server = fakeServer();
      const { store } = signedIn(server);
      server.sessions.clear();
      server.sessions.set(sessionToken(2), 42);
      const handle = webHandle({ fid: 42 });
      const client = tab(server, store, handle);
      // The other tab's sign-in lands while this request is out.
      server.fetch.mockImplementationOnce(async (path, init) => {
        store.write({ token: sessionToken(2), fid: 42, expiresAt: Date.now() + DAY });
        return fakeServerAnswer401(server, path, init);
      });
      expect(await client.request("/api/following")).toMatchObject({ ok: true });
      expect(store.read()?.token).toBe(sessionToken(2));
      expect(server.calls.map((c) => c.bearer)).toEqual([sessionToken(1), sessionToken(2)]);
      expect(handle.getToken).not.toHaveBeenCalled();
    });

    it.each([
      ["503", (s: Server) => void (s.down = true)],
      [
        "a network error",
        (s: Server) =>
          s.fetch.mockImplementationOnce(() => {
            throw new TypeError("Failed to fetch");
          }),
      ],
    ])("%s never forgets it", async (_label, breakIt) => {
      const server = fakeServer();
      const { store } = signedIn(server);
      breakIt(server);
      const result = await tab(server, store, webHandle({ fid: 42 })).request("/api/following");
      expect(result.ok).toBe(false);
      expect(store.read()?.token).toBe(sessionToken(1));
    });

    it("a timeout never forgets it", async () => {
      vi.useFakeTimers();
      const server = fakeServer();
      const { store } = signedIn(server);
      server.fetch.mockImplementationOnce(() => new Promise<Response>(() => {}));
      const pending = tab(server, store, webHandle({ fid: 42 })).request("/api/following");
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
      expect(await pending).toMatchObject({ code: "timeout" });
      expect(store.read()?.token).toBe(sessionToken(1));
    });
  });

  describe("account switch: the fid the client reports", () => {
    function stored(fid: number) {
      const server = fakeServer();
      const storage = memoryStorage();
      const store = createSessionStore({ storage: () => storage });
      server.sessions.set(sessionToken(1), fid);
      store.write({ token: sessionToken(1), fid, expiresAt: Date.now() + DAY });
      return { server, store };
    }

    it("another fid: the session is not sent (no personal data), it is forgotten, and a tap signs the new account in", async () => {
      const { server, store } = stored(42);
      const handle = webHandle({ fid: 7 });
      const client = tab(server, store, handle);
      expect(await client.request("/api/following")).toMatchObject({ code: "sign_in_needed" });
      expect(server.calls).toEqual([]);
      expect(store.read()).toBeNull();
      expect(await client.request("/api/follows", { tap: true })).toMatchObject({ ok: true, data: { fid: 7 } });
      await vi.waitFor(() => expect(store.read()?.fid).toBe(7));
    });

    it("no fid reported: the session is not sent and not forgotten; a tap signs in; no session is made for an unknown account", async () => {
      const { server, store } = stored(42);
      const handle = webHandle({ fid: 42, reported: "none" });
      const client = tab(server, store, handle);
      expect(await client.request("/api/following")).toMatchObject({ code: "sign_in_needed" });
      expect(server.calls).toEqual([]);
      expect(await client.request("/api/following", { tap: true })).toMatchObject({ ok: true });
      await flush();
      expect(server.calls.filter((c) => c.path === SESSION_PATH)).toEqual([]);
      expect(store.read()?.token).toBe(sessionToken(1));
    });

    it("the reported fid is never sent", async () => {
      const { server, store } = stored(42);
      await tab(server, store, webHandle({ fid: 42 })).request("/api/following");
      for (const [path, init] of server.fetch.mock.calls) {
        expect(path).not.toContain("42");
        expect(init.body ?? "").not.toContain("42");
        expect(JSON.stringify(init.headers)).not.toContain('"42"');
      }
    });
  });

  describe("revoked in one tab while another is open", () => {
    it("tab A deletes the data: A forgets the session; tab B, open on the same session, is signed out on its next request", async () => {
      const server = fakeServer();
      const storage = memoryStorage();
      const store = createSessionStore({ storage: () => storage });
      server.sessions.set(sessionToken(1), 42);
      store.write({ token: sessionToken(1), fid: 42, expiresAt: Date.now() + DAY });
      const a = tab(server, store, webHandle({ fid: 42 }));
      const bHandle = webHandle({ fid: 42 });
      const b = tab(server, store, bHandle);
      expect(await b.request("/api/following")).toMatchObject({ ok: true });
      expect(await deleteMyData(a)).toMatchObject({ ok: true });
      expect(server.sessions.size).toBe(0);
      expect(store.read()).toBeNull();
      expect(await b.request("/api/following")).toMatchObject({ code: "sign_in_needed" });
      expect(bHandle.getToken).not.toHaveBeenCalled();
    });

    it("tab B's request in flight with the revoked session: 401, then signed out, no loop", async () => {
      const server = fakeServer();
      const storage = memoryStorage();
      const store = createSessionStore({ storage: () => storage });
      server.sessions.set(sessionToken(1), 42);
      store.write({ token: sessionToken(1), fid: 42, expiresAt: Date.now() + DAY });
      const bHandle = webHandle({ fid: 42 });
      const b = tab(server, store, bHandle);
      // Revoked by tab A after B read the session, before the server answered.
      server.fetch.mockImplementationOnce(async (path, init) => {
        server.sessions.clear();
        store.forget(sessionToken(1));
        return fakeServerAnswer401(server, path, init);
      });
      expect(await b.request("/api/following")).toMatchObject({ code: "sign_in_needed" });
      expect(server.calls).toHaveLength(1);
      expect(bHandle.getToken).not.toHaveBeenCalled();
    });
  });

  describe("delete my data", () => {
    it("forgets the stored session once it succeeded; the JWT still in memory works on this page but makes no session", async () => {
      const server = fakeServer();
      const storage = memoryStorage();
      const store = createSessionStore({ storage: () => storage });
      const handle = webHandle({ fid: 42 });
      const client = tab(server, store, handle);
      await client.request("/api/follows", { tap: true });
      await vi.waitFor(() => expect(store.read()).not.toBeNull());
      expect(await deleteMyData(client)).toMatchObject({ ok: true });
      expect(store.read()).toBeNull();
      expect(server.sessions.size).toBe(0);
      expect(await client.request("/api/follows", { method: "POST", body: { tag: "#a" }, tap: true })).toMatchObject({ ok: true });
      await flush();
      expect(server.calls.filter((c) => c.path === SESSION_PATH)).toHaveLength(1);
      expect(store.read()).toBeNull();
      expect(await tab(server, store, webHandle({ fid: 42 })).request("/api/following")).toMatchObject({ code: "sign_in_needed" });
    });

    it("a failed delete keeps the stored session", async () => {
      const server = fakeServer();
      const storage = memoryStorage();
      const store = createSessionStore({ storage: () => storage });
      server.sessions.set(sessionToken(1), 42);
      store.write({ token: sessionToken(1), fid: 42, expiresAt: Date.now() + DAY });
      server.down = true;
      expect(await deleteMyData(tab(server, store, webHandle({ fid: 42 })))).toMatchObject({ ok: false, status: 503 });
      expect(store.read()?.token).toBe(sessionToken(1));
    });

    it("the sign-in made for the delete itself creates no session", async () => {
      const server = fakeServer();
      const storage = memoryStorage();
      const store = createSessionStore({ storage: () => storage });
      const handle = webHandle({ fid: 42 });
      expect(await deleteMyData(tab(server, store, handle))).toMatchObject({ ok: true });
      await flush();
      expect(handle.getToken).toHaveBeenCalledTimes(1);
      expect(server.calls.filter((c) => c.path === SESSION_PATH)).toEqual([]);
      expect(store.read()).toBeNull();
    });

    it("a delete while a sign-in is out (a Follow's): both share it, and it makes no session", async () => {
      const server = fakeServer();
      const storage = memoryStorage();
      const store = createSessionStore({ storage: () => storage });
      const handle = webHandle({ fid: 42, manual: true });
      const client = tab(server, store, handle);
      const follow = client.request("/api/follows", { method: "POST", body: { tag: "#a" }, tap: true });
      await vi.waitFor(() => expect(handle.getToken).toHaveBeenCalled());
      const deleting = deleteMyData(client);
      await flush();
      handle.approve();
      expect(await follow).toMatchObject({ ok: true });
      expect(await deleting).toMatchObject({ ok: true });
      await flush();
      expect(handle.getToken).toHaveBeenCalledTimes(1);
      expect(server.calls.filter((c) => c.path === SESSION_PATH)).toEqual([]);
      expect(server.sessions.size).toBe(0);
      expect(store.read()).toBeNull();
    });

    it("a sign-in that started before the delete and is approved after it makes no session", async () => {
      const server = fakeServer();
      const storage = memoryStorage();
      const store = createSessionStore({ storage: () => storage });
      const handle = webHandle({ fid: 42, manual: true });
      const client = tab(server, store, handle);
      // Signed out in this tab: the Follow tap starts a sign-in.
      const follow = client.request("/api/follows", { method: "POST", body: { tag: "#a" }, tap: true });
      await vi.waitFor(() => expect(handle.getToken).toHaveBeenCalled());
      // Another tab signs in meanwhile; this tab's delete uses that session.
      server.sessions.set(sessionToken(5), 42);
      store.write({ token: sessionToken(5), fid: 42, expiresAt: Date.now() + DAY });
      expect(await deleteMyData(client)).toMatchObject({ ok: true });
      expect(store.read()).toBeNull();
      handle.approve();
      expect(await follow).toMatchObject({ ok: true });
      await flush();
      expect(server.calls.filter((c) => c.path === SESSION_PATH)).toEqual([]);
      expect(server.sessions.size).toBe(0);
      expect(store.read()).toBeNull();
    });

    it("a session being created when the delete starts: the delete waits for it, so the server deletes it, and it is not stored", async () => {
      const server = fakeServer();
      const storage = memoryStorage();
      const store = createSessionStore({ storage: () => storage });
      server.holdSession = deferred();
      const client = tab(server, store, webHandle({ fid: 42 }));
      expect(await client.request("/api/follows", { method: "POST", body: { tag: "#a" }, tap: true })).toMatchObject({ ok: true });
      await vi.waitFor(() => expect(server.calls.some((c) => c.path === SESSION_PATH)).toBe(true));
      const deleting = deleteMyData(client);
      await flush();
      expect(server.calls.some((c) => c.path === "/api/me/data")).toBe(false);
      server.holdSession.release();
      expect(await deleting).toMatchObject({ ok: true });
      const order = server.calls.map((c) => c.path);
      expect(order.indexOf(SESSION_PATH)).toBeLessThan(order.indexOf("/api/me/data"));
      expect(server.sessions.size).toBe(0);
      await flush();
      expect(store.read()).toBeNull();
    });
  });

  describe("mobile keeps today's behaviour and stores nothing", () => {
    it("no storage access, no session request, sign-in without a tap as before", async () => {
      const server = fakeServer();
      const store: SessionStore = { read: vi.fn(() => null), write: vi.fn(() => true), forget: vi.fn() };
      const handle = webHandle({ fid: 42, web: false });
      const client = tab(server, store, handle);
      expect(await client.request("/api/following")).toMatchObject({ ok: true });
      expect(await deleteMyData(client)).toMatchObject({ ok: true });
      await flush();
      expect(server.calls.filter((c) => c.path === SESSION_PATH)).toEqual([]);
      expect(store.read).not.toHaveBeenCalled();
      expect(store.write).not.toHaveBeenCalled();
      expect(store.forget).not.toHaveBeenCalled();
    });
  });
});

/** The fake server's answer for a request whose session was refused: 401 unauthenticated. */
function fakeServerAnswer401(server: Server, path: string, init: RequestInit): Response {
  const bearer = String((init.headers as Record<string, string>).Authorization ?? "").replace(/^Bearer /, "");
  server.calls.push({ path, method: init.method ?? "GET", bearer, credentials: init.credentials });
  return new Response(JSON.stringify({ error: { code: "unauthenticated", message: "Sign in with Farcaster." } }), { status: 401 });
}
