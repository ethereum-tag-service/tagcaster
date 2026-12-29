// Authenticated calls from the mini app to Tagcaster's own API (/api/*). Client-safe: no SDK import (the SDK loads only
// in app/mini/MiniAppSdk.tsx, which hands its Quick Auth here with setMiniAuth).
//
// Each request carries `Authorization: Bearer <Quick Auth JWT>` from the SDK. The token is never logged, stored or put
// in a result or message here: the SDK keeps it in memory and reuses it until it expires.

/** The part of the SDK's `quickAuth` used here. The SDK's `sdk.quickAuth` satisfies it (typechecked in MiniAppSdk.tsx). */
export type MiniAuth = { getToken: () => Promise<{ token: string }> };

/** Codes added by this client; the API's own codes (lib/follows/api.ts ErrorCode) come through unchanged. */
export type ClientErrorCode = "outside_farcaster" | "sign_in_failed" | "network" | "bad_response";

export type ApiFailure = { ok: false; status: number; code: string; message: string };
export type ApiResult<T> = { ok: true; status: number; data: T } | ApiFailure;

export const CLIENT_MESSAGES: Record<ClientErrorCode, string> = {
  outside_farcaster: "Open Tagcaster in Farcaster to follow tags.",
  sign_in_failed: "Farcaster sign-in didn't finish. Try again.",
  network: "Couldn't reach Tagcaster. Check your connection and try again.",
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

export type ApiRequest = { method?: "GET" | "POST" | "DELETE"; body?: unknown };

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

export function createMiniApiClient({
  auth = defaultAuthSource,
  fetch: fetchImpl = (input, init) => fetch(input, init),
}: { auth?: Pick<MiniAuthSource, "get">; fetch?: FetchLike } = {}): MiniApiClient {
  return {
    available: async () => (await auth.get().catch(() => null)) !== null,

    async request<T>(path: string, { method = "GET", body }: ApiRequest = {}): Promise<ApiResult<T>> {
      const handle = await auth.get().catch(() => null);
      if (!handle) return clientFailure("outside_farcaster");
      let token: string;
      try {
        token = (await handle.getToken()).token;
      } catch {
        return clientFailure("sign_in_failed");
      }
      if (typeof token !== "string" || !token) return clientFailure("sign_in_failed");

      const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json" };
      if (body !== undefined) headers["Content-Type"] = "application/json";
      let response: Response;
      try {
        response = await fetchImpl(path, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          cache: "no-store",
          credentials: "omit",
        });
      } catch {
        return clientFailure("network");
      }
      let data: unknown = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      if (response.ok) {
        return data === null ? { ...clientFailure("bad_response"), status: response.status } : { ok: true, status: response.status, data: data as T };
      }
      const error = apiError(data);
      return error
        ? { ok: false, status: response.status, ...error }
        : { ...clientFailure("bad_response"), status: response.status };
    },
  };
}

let defaultClient: MiniApiClient | undefined;

/** The client the mini app's components use: MiniAppSdk's Quick Auth, the browser's fetch. */
export function miniApiClient(): MiniApiClient {
  return (defaultClient ??= createMiniApiClient());
}
