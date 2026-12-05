import "server-only";

import { Redis } from "@upstash/redis";
import type { Cast } from "./types";

// Per-cast cache entries in Upstash Redis, one key per cast hash.

export const CACHE_KEY_PREFIX = "tc:cast:v1:";
/** A found entry is served without refetching for this long. */
export const FOUND_FRESH_MS = 6 * 60 * 60 * 1000;
/** Redis keeps found entries this long, so a stale copy can stand in when Neynar fails. */
export const FOUND_TTL_SECONDS = 7 * 24 * 60 * 60;
export const NOT_FOUND_TTL_SECONDS = 60 * 60;
const REDIS_TIMEOUT_MS = 1_500;

export type CachedResult = { status: "found"; cast: Cast } | { status: "not_found" };

export interface CacheEntry {
  v: 1;
  /** Epoch milliseconds of the Neynar response. */
  fetchedAt: number;
  result: CachedResult;
}

export interface CacheWrite {
  key: string;
  value: CacheEntry;
  ttlSeconds: number;
}

/** The two operations getCasts needs. Tests pass an in-memory fake. */
export interface CastCacheStore {
  /** One value per key, in order; null for a miss. */
  mget(keys: string[]): Promise<unknown[]>;
  /** Pipelined SET key value EX ttl. */
  setMany(writes: CacheWrite[]): Promise<void>;
}

export function cacheKey(hash: string): string {
  return `${CACHE_KEY_PREFIX}${hash}`;
}

/** Validates a value read from Redis. Anything unexpected is a miss. */
export function parseCacheEntry(value: unknown, hash: string): CacheEntry | null {
  if (typeof value !== "object" || value === null) return null;
  const entry = value as Partial<CacheEntry>;
  if (entry.v !== 1 || typeof entry.fetchedAt !== "number") return null;
  const result = entry.result;
  if (!result || typeof result !== "object") return null;
  if (result.status === "not_found") return { v: 1, fetchedAt: entry.fetchedAt, result };
  if (result.status === "found" && result.cast?.hash === hash) {
    return { v: 1, fetchedAt: entry.fetchedAt, result };
  }
  return null;
}

/**
 * Upstash store from KV_REST_API_URL / KV_REST_API_TOKEN (Vercel Marketplace names).
 * Returns null when either is unset.
 */
export function createUpstashStore(env: NodeJS.ProcessEnv = process.env): CastCacheStore | null {
  const url = env.KV_REST_API_URL;
  const token = env.KV_REST_API_TOKEN;
  if (!url || !token) return null;

  const redis = new Redis({
    url,
    token,
    // A slow or down Redis must not hold up the page: one retry, short timeout.
    retry: { retries: 1, backoff: () => 100 },
    signal: () => AbortSignal.timeout(REDIS_TIMEOUT_MS),
    enableTelemetry: false,
  });

  return {
    async mget(keys) {
      if (keys.length === 0) return [];
      return redis.mget<unknown[]>(...keys);
    },
    async setMany(writes) {
      if (writes.length === 0) return;
      const pipeline = redis.pipeline();
      for (const w of writes) pipeline.set(w.key, w.value, { ex: w.ttlSeconds });
      await pipeline.exec();
    },
  };
}
