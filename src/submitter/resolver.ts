/**
 * Resolve a Farcaster fid to the cast author's ETH address, in the submitter
 * (not on the ingest path). First verified ETH address, else the custody
 * address. The author's username comes from the same response (for the
 * target-data title). Results are cached in memory (default TTL 24 h).
 *
 * There is no fallback address: a record is attributed to the cast author or
 * it is not written. "unavailable" keeps the job waiting; "not_found" fails it.
 */

import { type Address, getAddress, isAddress } from "viem";
import { normalizeUsername } from "../utils/castText.js";
import type { TaggerResolution, TaggerResolver } from "./types.js";

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const NOT_FOUND_TTL_MS = 60 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 50_000;

interface NeynarUserResponse {
  users?: Array<{
    fid: number;
    username?: string;
    custody_address?: string;
    verified_addresses?: { eth_addresses?: string[] };
  }>;
}

export type FetchFn = (url: string, init: { headers: Record<string, string> }) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

/** Pick the author address from a Neynar user record. */
export function pickAuthorAddress(user: NonNullable<NeynarUserResponse["users"]>[number]): Address | undefined {
  const candidates = [...(user.verified_addresses?.eth_addresses ?? []), user.custody_address ?? ""];
  const found = candidates.find((a) => isAddress(a));
  return found ? getAddress(found) : undefined;
}

export class NeynarTaggerResolver implements TaggerResolver {
  private cache = new Map<number, { value: TaggerResolution; expiresAt: number }>();

  constructor(
    private readonly apiKey: string | undefined,
    private readonly options: { ttlMs?: number; fetch?: FetchFn; now?: () => number; maxEntries?: number } = {},
  ) {}

  async resolve(fid: number): Promise<TaggerResolution> {
    const now = (this.options.now ?? Date.now)();
    const hit = this.cache.get(fid);
    if (hit && now < hit.expiresAt) return hit.value;

    if (!this.apiKey) {
      return { status: "unavailable", error: "NEYNAR_API_KEY is not set" };
    }

    const fetchFn = this.options.fetch ?? (globalThis.fetch as unknown as FetchFn);
    let response: Awaited<ReturnType<FetchFn>>;
    try {
      response = await fetchFn(`https://api.neynar.com/v2/farcaster/user/bulk?fids=${fid}`, {
        headers: { Accept: "application/json", api_key: this.apiKey },
      });
    } catch (error) {
      return { status: "unavailable", error: error instanceof Error ? error.message : String(error) };
    }
    if (!response.ok) {
      return { status: "unavailable", error: `Neynar HTTP ${response.status}` };
    }

    let body: NeynarUserResponse;
    try {
      body = (await response.json()) as NeynarUserResponse;
    } catch (error) {
      // A 200 with a non-JSON body (proxy error page, truncated response).
      return { status: "unavailable", error: `Neynar body not JSON: ${error instanceof Error ? error.message : String(error)}` };
    }
    // Only the user whose fid matches: never attribute a cast to someone else.
    const user = body.users?.find((u) => u.fid === fid);
    const address = user ? pickAuthorAddress(user) : undefined;

    // The same response carries the username for the target-data title.
    const username = normalizeUsername(user?.username);

    const value: TaggerResolution = address
      ? { status: "ok", address, ...(username ? { username } : {}) }
      : { status: "not_found", error: user ? `fid ${fid} has no ETH address` : `fid ${fid} not found` };
    const ttl = value.status === "ok" ? (this.options.ttlMs ?? DEFAULT_TTL_MS) : NOT_FOUND_TTL_MS;
    this.remember(fid, { value, expiresAt: now + ttl }, now);
    return value;
  }

  /** Number of cached fids (for tests). */
  get cacheSize(): number {
    return this.cache.size;
  }

  /** Insert with a bound: sweep expired entries when full, then evict the oldest. */
  private remember(fid: number, entry: { value: TaggerResolution; expiresAt: number }, now: number): void {
    const max = this.options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.cache.delete(fid);
    if (this.cache.size >= max) {
      for (const [key, cached] of this.cache) {
        if (cached.expiresAt <= now) this.cache.delete(key);
      }
    }
    while (this.cache.size >= max) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
    this.cache.set(fid, entry);
  }
}

/** Resolver from a fixed map. For tests and local forks. */
export class StaticTaggerResolver implements TaggerResolver {
  constructor(
    private readonly addresses: Record<number, Address>,
    private readonly usernames: Record<number, string> = {},
  ) {}

  async resolve(fid: number): Promise<TaggerResolution> {
    const address = this.addresses[fid];
    if (!address) return { status: "not_found", error: `fid ${fid} not in static map` };
    const username = normalizeUsername(this.usernames[fid]);
    return { status: "ok", address, ...(username ? { username } : {}) };
  }
}
