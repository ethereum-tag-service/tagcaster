/**
 * Is a cast shown in the Farcaster app? (tagcaster-mau)
 *
 * The Farcaster app refuses to show casts from some accounts. Such a cast is
 * on the network (hubs and Neynar return it), but the app's API answers
 * "Cast 0x… is not available". Tagcaster does not write records for those.
 *
 * Signal: GET {baseUrl}/v2/thread-casts?castHash=0x<40 hex>, no auth.
 * Observed 2026-12-02:
 *  - shown cast: HTTP 200, {"result":{"casts":[…]}} and the cast (root or
 *    reply) is in `casts`;
 *  - hidden cast: HTTP 404, {"errors":[{"message":"Cast 0x… is not available"}]};
 *  - hash the app does not know (yet): HTTP 200, {"result":{"casts":[]}};
 *  - malformed hash: HTTP 400 with a schema error.
 *
 * The API is undocumented and may change, lag behind the hub, or rate-limit.
 * So the answer has three values, and only an exact match counts:
 *  - "visible": 2xx and `result.casts` contains this cast hash;
 *  - "hidden": the body is the "Cast <this hash> is not available" error;
 *  - "unknown": everything else (timeout, network error, HTTP 429 or 5xx,
 *    a body that is not JSON, an empty `casts`, any other shape).
 *
 * check() never throws. Nothing from the response body is logged.
 */

export type CastVisibility = "visible" | "hidden" | "unknown";

export interface CastVisibilityChecker {
  /** `castHash`: 40 hex characters, with or without a 0x prefix. Never throws. */
  check(castHash: string): Promise<CastVisibility>;
}

export const DEFAULT_FARCASTER_APP_API_URL = "https://api.farcaster.xyz";
const DEFAULT_TIMEOUT_MS = 5_000;

export type VisibilityFetchFn = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<{ status: number; json: () => Promise<unknown> }>;

/** tag_jobs stores the hash without a prefix; the API wants 0x and 40 hex characters. */
export function normalizeCastHash(castHash: string): string | undefined {
  const hex = castHash.replace(/^0x/i, "").toLowerCase();
  return /^[0-9a-f]{40}$/.test(hex) ? `0x${hex}` : undefined;
}

/** Classify one response. Exported for tests. */
export function classifyVisibilityResponse(status: number, body: unknown, hash: string): CastVisibility {
  // Rate limit or server trouble says nothing about the cast, whatever the body.
  if (status === 429 || status >= 500) return "unknown";
  if (typeof body !== "object" || body === null) return "unknown";
  const { errors, result } = body as { errors?: unknown; result?: unknown };

  if (Array.isArray(errors)) {
    const hidden = errors.some((e) => {
      const message = (e as { message?: unknown } | null)?.message;
      return typeof message === "string" && message.toLowerCase() === `cast ${hash} is not available`;
    });
    return hidden ? "hidden" : "unknown";
  }

  if (status >= 200 && status < 300 && typeof result === "object" && result !== null) {
    const casts = (result as { casts?: unknown }).casts;
    if (!Array.isArray(casts)) return "unknown";
    const shown = casts.some((c) => {
      const h = (c as { hash?: unknown } | null)?.hash;
      return typeof h === "string" && h.toLowerCase() === hash;
    });
    return shown ? "visible" : "unknown";
  }
  return "unknown";
}

export class FarcasterAppCastVisibility implements CastVisibilityChecker {
  private readonly baseUrl: string;

  constructor(
    baseUrl: string = DEFAULT_FARCASTER_APP_API_URL,
    private readonly options: { fetch?: VisibilityFetchFn; timeoutMs?: number } = {},
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  async check(castHash: string): Promise<CastVisibility> {
    const hash = normalizeCastHash(castHash);
    if (!hash) return "unknown";

    const fetchFn = this.options.fetch ?? (globalThis.fetch as unknown as VisibilityFetchFn);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The race bounds the whole call (headers and body), also for a fetch
    // that ignores the abort signal.
    const timeout = new Promise<"unknown">((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve("unknown");
      }, this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    });

    const request = (async (): Promise<CastVisibility> => {
      const response = await fetchFn(`${this.baseUrl}/v2/thread-casts?castHash=${hash}`, {
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (response.status === 429 || response.status >= 500) return "unknown";
      return classifyVisibilityResponse(response.status, await response.json(), hash);
    })().catch((): CastVisibility => "unknown");

    try {
      return await Promise.race([request, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
