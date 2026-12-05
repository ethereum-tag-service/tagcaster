import "server-only";

// Cast hydration for a feed page: Redis first, Neynar for misses and stale
// entries, write-back. Neither Redis nor Neynar failing fails the page.
//
// 1. One MGET for every key.
// 2. One Neynar call per chunk of misses plus stale entries.
// 3. One pipelined SET ... EX for what Neynar answered.

import {
  type CacheEntry,
  type CacheWrite,
  type CastCacheStore,
  FOUND_FRESH_MS,
  FOUND_TTL_SECONDS,
  NOT_FOUND_TTL_SECONDS,
  cacheKey,
  createUpstashStore,
  parseCacheEntry,
} from "./cache";
import { type FetchLike, NEYNAR_MAX_HASHES_PER_CALL, chunk, fetchCastChunk } from "./neynar";
import { normalizeCastHash } from "./normalize";
import type { CastResult } from "./types";

export type { Cast, CastAuthor, CastChannel, CastEmbed, CastResult } from "./types";
export { normalizeCastHash } from "./normalize";

export interface CastHydratorDeps {
  /** Null: no cache, every call goes to Neynar. */
  store: CastCacheStore | null;
  fetch: FetchLike;
  /** Undefined or empty: Neynar is treated as down. */
  apiKey: string | undefined;
  now?: () => number;
  warn?: (message: string) => void;
  neynarTimeoutMs?: number;
  maxHashesPerCall?: number;
}

export type GetCasts = (hashes: string[]) => Promise<Map<string, CastResult>>;

export function createCastHydrator(deps: CastHydratorDeps): GetCasts {
  const now = deps.now ?? Date.now;
  const warn = deps.warn ?? ((message: string) => console.warn(message));
  const maxPerCall = deps.maxHashesPerCall ?? NEYNAR_MAX_HASHES_PER_CALL;

  return async function getCasts(hashes) {
    const results = new Map<string, CastResult>();
    const valid: string[] = [];
    for (const input of hashes) {
      const hash = normalizeCastHash(input);
      if (!hash) {
        // Not a cast hash: Neynar would reject the whole chunk, so never send it.
        results.set(input.trim().toLowerCase(), { status: "not_found" });
      } else if (!valid.includes(hash)) {
        valid.push(hash);
      }
    }
    if (valid.length === 0) return results;

    const t = now();
    const cached = await readCache(deps.store, valid, warn);
    const stale = new Map<string, CacheEntry>();
    const toFetch: string[] = [];
    for (const hash of valid) {
      const entry = cached.get(hash);
      if (!entry) {
        toFetch.push(hash);
      } else if (entry.result.status === "not_found") {
        results.set(hash, { status: "not_found" });
      } else if (t - entry.fetchedAt < FOUND_FRESH_MS) {
        results.set(hash, { status: "found", cast: entry.result.cast, stale: false });
      } else {
        stale.set(hash, entry);
        toFetch.push(hash);
      }
    }
    if (toFetch.length === 0) return results;

    const apiKey = deps.apiKey;
    const chunks = chunk(toFetch, maxPerCall);
    const answers = apiKey
      ? await Promise.all(
          chunks.map((c) =>
            fetchCastChunk(c, { apiKey, fetch: deps.fetch, timeoutMs: deps.neynarTimeoutMs, warn }),
          ),
        )
      : (warn("[casts] NEYNAR_API_KEY is not set; casts render onchain-only"),
        chunks.map(() => ({ ok: false as const })));

    const writes: CacheWrite[] = [];
    const fetchedAt = now();
    chunks.forEach((hashesInChunk, i) => {
      const answer = answers[i];
      for (const hash of hashesInChunk) {
        if (answer.ok) {
          const cast = answer.casts.get(hash);
          if (cast) {
            results.set(hash, { status: "found", cast, stale: false });
            writes.push({
              key: cacheKey(hash),
              value: { v: 1, fetchedAt, result: { status: "found", cast } },
              ttlSeconds: FOUND_TTL_SECONDS,
            });
          } else {
            results.set(hash, { status: "not_found" });
            writes.push({
              key: cacheKey(hash),
              value: { v: 1, fetchedAt, result: { status: "not_found" } },
              ttlSeconds: NOT_FOUND_TTL_SECONDS,
            });
          }
        } else {
          const old = stale.get(hash);
          results.set(
            hash,
            old && old.result.status === "found"
              ? { status: "found", cast: old.result.cast, stale: true }
              : { status: "unavailable" },
          );
        }
      }
    });

    await writeCache(deps.store, writes, warn);
    return results;
  };
}

async function readCache(
  store: CastCacheStore | null,
  hashes: string[],
  warn: (message: string) => void,
): Promise<Map<string, CacheEntry>> {
  const out = new Map<string, CacheEntry>();
  if (!store) return out;
  try {
    const values = await store.mget(hashes.map(cacheKey));
    hashes.forEach((hash, i) => {
      const entry = parseCacheEntry(values[i], hash);
      if (entry) out.set(hash, entry);
    });
  } catch (error) {
    warn(`[casts] Redis read failed (${errorName(error)}); fetching from Neynar`);
  }
  return out;
}

async function writeCache(
  store: CastCacheStore | null,
  writes: CacheWrite[],
  warn: (message: string) => void,
): Promise<void> {
  if (!store || writes.length === 0) return;
  try {
    await store.setMany(writes);
  } catch (error) {
    warn(`[casts] Redis write failed (${errorName(error)})`);
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown error";
}

let defaultHydrator: GetCasts | undefined;

/**
 * Hydrates cast hashes from the environment: NEYNAR_API_KEY, and
 * KV_REST_API_URL / KV_REST_API_TOKEN for the cache. Keys of the returned
 * map are normalized hashes (see normalizeCastHash).
 */
export function getCasts(hashes: string[]): Promise<Map<string, CastResult>> {
  if (!defaultHydrator) {
    let store: CastCacheStore | null = null;
    try {
      store = createUpstashStore();
      if (!store) console.warn("[casts] KV_REST_API_URL / KV_REST_API_TOKEN not set; no cast cache");
    } catch (error) {
      console.warn(`[casts] Redis client setup failed (${errorName(error)}); no cast cache`);
    }
    defaultHydrator = createCastHydrator({
      store,
      fetch: (input, init) => fetch(input, init),
      apiKey: process.env.NEYNAR_API_KEY,
    });
  }
  return defaultHydrator(hashes);
}
