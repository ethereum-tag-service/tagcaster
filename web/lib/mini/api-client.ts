// Authenticated calls from the mini app to Tagcaster's own API (/api/*). Client-safe: no SDK import (the SDK loads only
// in app/mini/MiniAppSdk.tsx, which hands its Quick Auth here with setMiniAuth).
//
// Each request carries `Authorization: Bearer <token>`, never a cookie (`credentials: "omit"`). A token is never logged
// or put in a result or message here.
//
// Which token is decided here and only here:
//
// - Mobile clients (tagcaster-88r.51): the Quick Auth JWT from the SDK, which keeps it in memory and may ask for
//   sign-in at any time. Nothing is stored.
// - Farcaster web, where Quick Auth's getToken() makes Farcaster ask the person to sign in on their phone
//   (tagcaster-88r.51, .52), in this order:
//   1. the stored session (lib/mini/session-store.ts, localStorage), when its fid is the fid the client reports;
//   2. the Quick Auth JWT already in the SDK's memory;
//   3. only for a request the person started with a tap (`tap: true`): sign-in. Without a tap: `sign_in_needed`.
//   After a sign-in that a tap started, a session is created (POST /api/session) and stored, in the background: a
//   failure there never fails or delays the request; the person is asked again next time.
//   A 401 for the stored session forgets it (if it is still the stored one) and the request goes once more as signed
//   out. A 503, a network error or a timeout keeps it.
// - "Delete my data" (`endsSessions`): no session is created from a sign-in that started before it ended (its own
//   included), one being created is let land first so the server deletes it too, and the stored session is forgotten
//   once the delete succeeded. The JWT left in the SDK's memory still works on this page, but never makes a session.

import { isSessionToken } from "@/lib/session-token";
import { createSessionStore, parseStoredSession, type SessionStore, type StoredSession } from "./session-store";

/**
 * The part of the SDK's `quickAuth` used here, as MiniAppSdk.tsx hands it over. `token`: the token already in memory
 * and not about to expire, read without asking anyone (the SDK's `quickAuth.token`). `web`: Farcaster web
 * (lib/mini/bridge.ts hostIsWeb), where sign-in waits for a tap. Without it, the client behaves as on mobile. `fid`:
 * the account the client reports (lib/mini/bridge.ts contextFid). Untrusted: it only keeps a stored session of another
 * account from being used; it is never sent and never proves anything.
 */
export type MiniAuth = {
  getToken: () => Promise<{ token: string }>;
  readonly token?: string;
  readonly web?: boolean;
  readonly fid?: number;
};

/** The session endpoint (lib/session/api.ts). */
export const SESSION_PATH = "/api/session";

/** Codes added by this client; the API's own codes (lib/follows/api.ts ErrorCode) come through unchanged. */
export type ClientErrorCode = "outside_farcaster" | "sign_in_needed" | "sign_in_failed" | "network" | "timeout" | "bad_response";

/** How long one API call (response and body) may take. */
export const REQUEST_TIMEOUT_MS = 10_000;
/** How long getToken may take. Longer than a request: the client may ask the person to approve the sign-in. */
export const SIGN_IN_TIMEOUT_MS = 30_000;
/** On Farcaster web the person approves on their phone after a tap, which can take longer. */
export const WEB_SIGN_IN_TIMEOUT_MS = 120_000;

const TIMED_OUT = Symbol("timed out");

/** `promise`, or TIMED_OUT after `ms`; the timer is cleared either way. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<typeof TIMED_OUT>((resolve) => (timer = setTimeout(() => resolve(TIMED_OUT), ms)));
  return Promise.race([promise, expired]).finally(() => clearTimeout(timer));
}

export type ApiFailure = { ok: false; status: number; code: string; message: string };
export type ApiResult<T> = { ok: true; status: number; data: T } | ApiFailure;

export const CLIENT_MESSAGES: Record<ClientErrorCode, string> = {
  outside_farcaster: "Open Tagcaster in Farcaster to follow tags.",
  sign_in_needed: "Sign in to see your tags.",
  sign_in_failed: "Farcaster sign-in didn't finish. Try again.",
  network: "Couldn't reach Tagcaster. Check your connection and try again.",
  timeout: "Tagcaster took too long to answer. Try again.",
  bad_response: "Something went wrong. Try again soon.",
};

const clientFailure = (code: ClientErrorCode): ApiFailure => ({ ok: false, status: 0, code, message: CLIENT_MESSAGES[code] });

/**
 * Where the Quick Auth handle comes from: `get()` resolves once MiniAppSdk has decided — the handle inside a confirmed
 * Farcaster client, null outside one (or when the SDK fails to load). Until then it stays pending.
 */
export type MiniAuthSource = { get: () => Promise<MiniAuth | null>; set: (auth: MiniAuth | null) => void };

export function createMiniAuthSource(): MiniAuthSource {
  let resolve: (auth: MiniAuth | null) => void = () => {};
  let current = new Promise<MiniAuth | null>((r) => (resolve = r));
  let settled = false;
  return {
    get: () => current,
    set(auth) {
      if (settled) current = Promise.resolve(auth);
      else resolve(auth);
      settled = true;
    },
  };
}

/** The page's one source; MiniAppSdk sets it. */
const defaultAuthSource = createMiniAuthSource();

/** Called by MiniAppSdk only: the SDK's Quick Auth inside a confirmed client, null otherwise. */
export function setMiniAuth(auth: MiniAuth | null): void {
  defaultAuthSource.set(auth);
}

/**
 * `tap`: the person tapped for this request, so on Farcaster web it may ask them to sign in. `endsSessions`: the
 * request deletes the person's data, sessions included (DELETE /api/me/data): no session comes out of it.
 */
export type ApiRequest = { method?: "GET" | "POST" | "DELETE"; body?: unknown; tap?: boolean; endsSessions?: boolean };

export type MiniApiClient = {
  /** True inside a confirmed Farcaster client (waits for MiniAppSdk to decide). */
  available: () => Promise<boolean>;
  /** One call to `path` (same origin, e.g. "/api/follows"); never throws. */
  request: <T>(path: string, init?: ApiRequest) => Promise<ApiResult<T>>;
};

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

function apiError(body: unknown): { code: string; message: string } | null {
  const error = (body as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  return typeof error?.code === "string" && typeof error.message === "string" ? { code: error.code, message: error.message } : null;
}

/** The account the client reports, when it is a plausible fid; read guarded (a handle may throw). */
function reportedFid(handle: MiniAuth): number | undefined {
  let fid: unknown;
  try {
    fid = handle.fid;
  } catch {
    fid = undefined;
  }
  return typeof fid === "number" && Number.isSafeInteger(fid) && fid > 0 ? fid : undefined;
}

/** The JWT already in the SDK's memory, read without asking; read guarded. */
function memoryToken(handle: MiniAuth): string | undefined {
  try {
    const token = handle.token;
    return typeof token === "string" && token ? token : undefined;
  } catch {
    return undefined;
  }
}

/** POST /api/session's answer as a session to store, or null. `expiresAt` comes as ISO 8601. */
function sessionFromAnswer(data: unknown, now: number): StoredSession | null {
  const answer = data as { token?: unknown; fid?: unknown; expiresAt?: unknown } | null;
  if (!answer || typeof answer !== "object" || !isSessionToken(answer.token) || typeof answer.expiresAt !== "string") return null;
  const session = parseStoredSession({ token: answer.token, fid: answer.fid, expiresAt: Date.parse(answer.expiresAt) });
  return session && session.expiresAt > now ? session : null;
}

/** One sign-in (getToken) shared by every request that waits for it. */
type SignIn = { promise: Promise<{ token: string }>; epoch: number; noSession: boolean };

export function createMiniApiClient({
  auth = defaultAuthSource,
  fetch: fetchImpl = (input, init) => fetch(input, init),
  store = createSessionStore(),
  now = Date.now,
}: { auth?: Pick<MiniAuthSource, "get">; fetch?: FetchLike; store?: SessionStore; now?: () => number } = {}): MiniApiClient {
  // "Delete my data" fences: `epoch` changes when one starts and when it ends, so a sign-in that started before makes
  // no session; while `deleting`, none is created at all; `creating` holds the session requests still out, which a
  // delete waits for, so the server deletes what they made.
  let epoch = 0;
  let deleting = 0;
  const creating = new Set<Promise<void>>();

  /** One API call with `token`; never throws. */
  async function send<T>(path: string, method: string, body: unknown, token: string): Promise<ApiResult<T>> {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    // One deadline for the response and its body: it aborts the request, and the race also ends a fetch that
    // ignores the signal.
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(TIMED_OUT);
      }, REQUEST_TIMEOUT_MS);
    });
    let response: Response;
    let data: unknown = null;
    try {
      const answered = await Promise.race([
        fetchImpl(path, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          cache: "no-store",
          credentials: "omit",
          signal: controller.signal,
        }),
        expired,
      ]);
      if (answered === TIMED_OUT) return clientFailure("timeout");
      response = answered;
      const parsed = await Promise.race([response.json().then((value: unknown) => ({ value }), () => ({ value: null })), expired]);
      if (parsed === TIMED_OUT || controller.signal.aborted) return clientFailure("timeout");
      data = parsed.value;
    } catch {
      return clientFailure(controller.signal.aborted ? "timeout" : "network");
    } finally {
      clearTimeout(timer);
    }
    if (response.ok) {
      return data === null ? { ...clientFailure("bad_response"), status: response.status } : { ok: true, status: response.status, data: data as T };
    }
    const error = apiError(data);
    return error
      ? { ok: false, status: response.status, ...error }
      : { ...clientFailure("bad_response"), status: response.status };
  }

  /**
   * After a sign-in on Farcaster web: one session from its fresh JWT, stored when it is for the account the client
   * reports. In the background; every failure is dropped (the person is asked again next time).
   */
  function keepSession(handle: MiniAuth, signIn: SignIn, jwt: unknown) {
    if (!handle.web || signIn.noSession || signIn.epoch !== epoch || deleting > 0) return;
    const fid = reportedFid(handle);
    if (fid === undefined || typeof jwt !== "string" || !jwt) return;
    const run = send(SESSION_PATH, "POST", undefined, jwt)
      .then((result) => {
        // A delete that began meanwhile waits for this answer, then deletes the session; it is not kept here.
        if (!result.ok || signIn.epoch !== epoch || deleting > 0) return;
        const session = sessionFromAnswer(result.data, now());
        if (session && session.fid === fid) store.write(session);
      })
      .catch(() => {});
    creating.add(run);
    void run.finally(() => creating.delete(run));
  }

  // One sign-in at a time: requests that need it while one is out wait for the same one, also after their own wait
  // timed out (a late approval still lands in the SDK's memory, and no second prompt opens). It makes at most one
  // session, however many requests wait for it.
  let signingIn: SignIn | null = null;
  const signIn = (handle: MiniAuth, noSession: boolean) => {
    if (!signingIn) {
      const started = Promise.resolve().then(() => handle.getToken());
      const current: SignIn = { promise: started, epoch, noSession: false };
      signingIn = current;
      started
        .finally(() => {
          if (signingIn === current) signingIn = null;
        })
        .catch(() => {});
      started.then((got) => keepSession(handle, current, got?.token), () => {});
    }
    if (noSession) signingIn.noSession = true;
    return signingIn.promise;
  };

  /** The token for one attempt, in the order in the header; `refused`: a session token the API just refused. */
  async function pick(handle: MiniAuth, tap: boolean, refused: string | null, noSession: boolean) {
    if (handle.web) {
      const stored = store.read();
      if (stored && stored.token !== refused) {
        const fid = reportedFid(handle);
        if (fid === stored.fid) return { token: stored.token, session: true };
        // Another account is signed in to Farcaster in this browser: that session is not theirs.
        if (fid !== undefined) store.forget(stored.token);
      }
    }
    let token = memoryToken(handle);
    if (!token) {
      // Farcaster web: never ask without a tap.
      if (handle.web && !tap) return clientFailure("sign_in_needed");
      try {
        const got = await within(signIn(handle, noSession), handle.web ? WEB_SIGN_IN_TIMEOUT_MS : SIGN_IN_TIMEOUT_MS);
        // A sign-in that did not finish in time reads as one that did not finish.
        if (got === TIMED_OUT) return clientFailure("sign_in_failed");
        token = got?.token;
      } catch {
        return clientFailure("sign_in_failed");
      }
    }
    if (typeof token !== "string" || !token) return clientFailure("sign_in_failed");
    return { token, session: false };
  }

  return {
    available: async () => (await auth.get().catch(() => null)) !== null,

    async request<T>(path: string, { method = "GET", body, tap = false, endsSessions = false }: ApiRequest = {}): Promise<ApiResult<T>> {
      const handle = await auth.get().catch(() => null);
      if (!handle) return clientFailure("outside_farcaster");
      if (endsSessions) {
        deleting++;
        epoch++;
        await Promise.allSettled([...creating]);
      }
      try {
        let refused: string | null = null;
        for (;;) {
          const picked = await pick(handle, tap, refused, endsSessions);
          if ("ok" in picked) return picked;
          const result = await send<T>(path, method, body, picked.token);
          if (!result.ok && result.status === 401 && picked.session) {
            store.forget(picked.token);
            // Once more, as signed out: the JWT in memory, or a sign-in if this was a tap. Never a third time.
            if (refused === null) {
              refused = picked.token;
              continue;
            }
          }
          if (endsSessions && result.ok && handle.web) store.forget();
          return result;
        }
      } finally {
        if (endsSessions) {
          deleting--;
          epoch++;
        }
      }
    },
  };
}

let defaultClient: MiniApiClient | undefined;

/** The client the mini app's components use: MiniAppSdk's Quick Auth, the browser's fetch and localStorage. */
export function miniApiClient(): MiniApiClient {
  return (defaultClient ??= createMiniApiClient());
}
