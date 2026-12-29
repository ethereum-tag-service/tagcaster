import "server-only";

import { Redis } from "@upstash/redis";

// The site's Upstash Redis (Vercel Marketplace, env prefix KV_): the per-cast
// cache (lib/casts/cache.ts) and the per-fid rate limit (lib/rate-limit.ts).
// Server-side only.

const REDIS_TIMEOUT_MS = 1_500;

/**
 * An Upstash client from KV_REST_API_URL / KV_REST_API_TOKEN, or null when
 * either is unset. A slow or down Redis must not hold up a request: one retry,
 * short timeout.
 */
export function createUpstashRedis(env: Readonly<Record<string, string | undefined>> = process.env): Redis | null {
  const url = env.KV_REST_API_URL;
  const token = env.KV_REST_API_TOKEN;
  if (!url || !token) return null;
  return new Redis({
    url,
    token,
    retry: { retries: 1, backoff: () => 100 },
    signal: () => AbortSignal.timeout(REDIS_TIMEOUT_MS),
    enableTelemetry: false,
  });
}
