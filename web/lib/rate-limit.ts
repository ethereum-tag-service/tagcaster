import "server-only";

import { createUpstashRedis } from "./redis";

// Fixed-window rate limit per key in Upstash Redis: one counter per key and
// window (INCR, then EXPIRE so the key outlives its window and goes away).
//
// When Redis is not configured or fails, requests are allowed (fail open) and
// the failure is logged by error name only. The limit guards cost and abuse by
// a signed-in person; it is not what keeps their data safe (auth and the
// follow limit are), so an outage of the limiter should not take following
// down with it.

export type RateLimitDecision = { ok: true } | { ok: false; retryAfterSeconds: number };

export interface RateLimiter {
  /** Counts one request for `key` and decides whether it may proceed. */
  hit(key: string): Promise<RateLimitDecision>;
}

/**
 * Increments the counter at `key` and sets its time to live; returns the new
 * count. Tests pass an in-memory fake.
 */
export type WindowCounter = (key: string, ttlSeconds: number) => Promise<number>;

export interface FixedWindowOptions {
  /** Key namespace, e.g. "follows". */
  name: string;
  /** Requests allowed per window. */
  limit: number;
  windowSeconds: number;
  /** null: Redis is not configured, every request is allowed. */
  counter: WindowCounter | null;
  now?: () => number;
}

const KEY_PREFIX = "tc:rl:v1:";

export function fixedWindowLimiter({ name, limit, windowSeconds, counter, now = Date.now }: FixedWindowOptions): RateLimiter {
  let warnedUnconfigured = false;
  return {
    async hit(key) {
      if (!counter) {
        if (!warnedUnconfigured) {
          warnedUnconfigured = true;
          console.warn(`[rate-limit] ${name}: Redis is not configured; requests are not limited`);
        }
        return { ok: true };
      }
      const windowMs = windowSeconds * 1000;
      const nowMs = now();
      const window = Math.floor(nowMs / windowMs);
      let count: number;
      try {
        // Twice the window: the key is gone soon after its window ends.
        count = await counter(`${KEY_PREFIX}${name}:${key}:${window}`, windowSeconds * 2);
      } catch (error) {
        console.error(`[rate-limit] ${name}: Redis failed, allowing the request: ${(error as Error | null)?.name ?? "Error"}`);
        return { ok: true };
      }
      if (count <= limit) return { ok: true };
      const retryAfterSeconds = Math.max(1, Math.ceil(((window + 1) * windowMs - nowMs) / 1000));
      return { ok: false, retryAfterSeconds };
    },
  };
}

/**
 * INCR + EXPIRE in one Upstash pipeline (one HTTP request). Null when KV_* is
 * unset, or when the client can't be created (a malformed URL, say): fail
 * open, logged by error name only.
 */
export function upstashWindowCounter(env: Readonly<Record<string, string | undefined>> = process.env): WindowCounter | null {
  let redis;
  try {
    redis = createUpstashRedis(env);
  } catch (error) {
    console.error(`[rate-limit] Redis client could not be created; requests are not limited: ${(error as Error | null)?.name ?? "Error"}`);
    return null;
  }
  if (!redis) return null;
  return async (key, ttlSeconds) => {
    const [count] = await redis.pipeline().incr(key).expire(key, ttlSeconds).exec<[number, number]>();
    if (typeof count !== "number") throw new TypeError("Unexpected INCR reply");
    return count;
  };
}
