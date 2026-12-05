import "server-only";

// Neynar bulk cast lookup: GET /v2/farcaster/casts?casts=<hash,hash,...>.
//
// Observed behaviour (2026-11-28):
// - All hashes found: HTTP 200, { result: { casts: [...] } }.
// - Some hashes unknown: HTTP 206, unknown hashes omitted from `casts`.
// - Every hash unknown: HTTP 404, { code: "NotFound", message: "Cast not found" }.
// Neynar's API reference names no per-call limit; a 101-hash call succeeded.
// We chunk at NEYNAR_MAX_HASHES_PER_CALL to keep URLs short.

import { normalizeCast } from "./normalize";
import type { Cast } from "./types";

export const NEYNAR_CASTS_URL = "https://api.neynar.com/v2/farcaster/casts";
export const NEYNAR_MAX_HASHES_PER_CALL = 50;
export const NEYNAR_TIMEOUT_MS = 5_000;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface NeynarOptions {
  apiKey: string;
  fetch: FetchLike;
  timeoutMs?: number;
  warn: (message: string) => void;
}

/** Casts Neynar returned, keyed by hash. A requested hash missing from `casts` is not found. */
export type NeynarChunkResult = { ok: true; casts: Map<string, Cast> } | { ok: false };

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.name : "unknown error";
}

/** One Neynar call. Never throws; failures come back as { ok: false }. */
export async function fetchCastChunk(
  hashes: string[],
  options: NeynarOptions,
): Promise<NeynarChunkResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? NEYNAR_TIMEOUT_MS);
  try {
    const url = `${NEYNAR_CASTS_URL}?casts=${hashes.join(",")}`;
    const response = await options.fetch(url, {
      headers: { "x-api-key": options.apiKey, accept: "application/json" },
      signal: controller.signal,
      cache: "no-store",
    });
    const body: unknown = await response.json().catch(() => undefined);

    if (response.status === 404 && isNotFoundBody(body)) {
      return { ok: true, casts: new Map() };
    }
    if (!response.ok) {
      options.warn(`[casts] Neynar returned HTTP ${response.status} for ${hashes.length} hashes`);
      return { ok: false };
    }
    const rawCasts = extractCasts(body);
    if (!rawCasts) {
      options.warn(`[casts] Neynar response had no result.casts array (HTTP ${response.status})`);
      return { ok: false };
    }

    const requested = new Set(hashes);
    const casts = new Map<string, Cast>();
    for (const raw of rawCasts) {
      const cast = normalizeCast(raw);
      if (cast && requested.has(cast.hash)) casts.set(cast.hash, cast);
    }
    return { ok: true, casts };
  } catch (error) {
    options.warn(`[casts] Neynar request failed (${describeError(error)}) for ${hashes.length} hashes`);
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

function isNotFoundBody(body: unknown): boolean {
  return typeof body === "object" && body !== null && (body as { code?: unknown }).code === "NotFound";
}

function extractCasts(body: unknown): unknown[] | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const result = (body as { result?: unknown }).result;
  if (typeof result !== "object" || result === null) return undefined;
  const casts = (result as { casts?: unknown }).casts;
  return Array.isArray(casts) ? casts : undefined;
}
