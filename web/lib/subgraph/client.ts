import "server-only";

// Part of the subgraph data layer; a client import fails the build.

import { createHash } from "node:crypto";
import { unstable_cache } from "next/cache";
import type { SubgraphConfig } from "./config";
import { endpointLabel, redact, SubgraphError } from "./errors";

export const REQUEST_TIMEOUT_MS = 10_000;

export type CachePolicy = {
  /** Seconds a successful result stays fresh. Must be > 0. */
  revalidate: number;
  /** Next cache tags, for on-demand revalidateTag. */
  tags: string[];
};

type GraphQLResponse<T> = {
  data?: T | null;
  errors?: { message?: unknown }[];
};

/**
 * Run one GraphQL query and cache only a parsed success.
 *
 * The Graph returns GraphQL errors with HTTP 200, and the Next fetch cache
 * stores any 200, so the fetch itself is `no-store`. The cache sits on the
 * result instead: `unstable_cache` stores what the function resolves to and
 * stores nothing when it throws (a failed background revalidation keeps the
 * stale value). `"use cache"` would need `cacheComponents` enabled app-wide.
 *
 * The key covers the endpoint (hashed: Next logs keys on revalidation failure),
 * the query, the variables and the revalidate window. It does not cover the
 * API key: the key changes who pays, not what the deployment returns, and a
 * refused key throws, so nothing is cached under it.
 */
export function subgraphQuery<T>(
  config: SubgraphConfig,
  query: string,
  variables: Record<string, unknown>,
  cache: CachePolicy,
): Promise<T> {
  const keyParts = [
    "tagcaster-subgraph",
    endpointHash(config.url),
    query,
    JSON.stringify(variables),
    String(cache.revalidate),
  ];
  return unstable_cache(() => fetchQuery<T>(config, query, variables), keyParts, {
    revalidate: cache.revalidate,
    tags: cache.tags,
  })();
}

function endpointHash(url: string): string {
  return createHash("sha256").update(url).digest("hex").slice(0, 16);
}

/**
 * An upstream error text that means the endpoint refused the API key or its
 * billing (bad or missing key, spending cap or query limit reached). The
 * gateway reports these as HTTP 200 with `errors`.
 */
const AUTH_OR_PAYMENT_RE =
  /\b(auth|authori[sz]ation|unauthori[sz]ed|forbidden|api[ _-]?key|bearer|payment|billing|spending|query limit|quota)\b/i;

/** The billing subset of AUTH_OR_PAYMENT_RE; any other match is reported as "API key". */
const BILLING_RE = /\b(payment|billing|spending|query limit|quota)\b/i;

/**
 * POST one GraphQL query, uncached. Throws SubgraphError on any failure.
 *
 * The API key travels only in the `Authorization` header and only when
 * config.apiKey is set (the gateway; see readSubgraphConfig). Redirects are
 * refused (`redirect: "error"` rejects the fetch, reported as "network"), so
 * neither the header nor the query body follows one to another host.
 */
export async function fetchQuery<T>(
  config: SubgraphConfig,
  query: string,
  variables: Record<string, unknown>,
): Promise<T> {
  const host = endpointLabel(config.url);
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
  if (config.apiKey) headers.authorization = `Bearer ${config.apiKey}`;

  let res: Response;
  try {
    res = await fetch(config.url, {
      method: "POST",
      headers,
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      cache: "no-store",
      redirect: "error",
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      throw new SubgraphError("timeout", `Subgraph request to ${host} timed out after ${REQUEST_TIMEOUT_MS} ms`);
    }
    // Report only the error code (e.g. ECONNREFUSED); runtime messages can echo the URL.
    const code = errorCode(err);
    throw new SubgraphError("network", `Subgraph request to ${host} failed${code ? ` (${code})` : ""}`);
  }

  if (res.status === 401 || res.status === 402 || res.status === 403) {
    throw new SubgraphError(
      "upstream_auth",
      `Subgraph endpoint ${host} refused the request (HTTP ${res.status}): API key or billing`,
      { status: res.status },
    );
  }
  if (res.status !== 200) {
    throw new SubgraphError("http", `Subgraph request to ${host} returned HTTP ${res.status}`, {
      status: res.status,
    });
  }

  let body: GraphQLResponse<T>;
  try {
    body = (await res.json()) as GraphQLResponse<T>;
  } catch {
    throw new SubgraphError("invalid_response", `Subgraph response from ${host} was not JSON`);
  }

  if (Array.isArray(body?.errors) && body.errors.length > 0) {
    const messages = body.errors.map((e) => (typeof e?.message === "string" ? e.message : ""));
    const authText = messages.find((m) => AUTH_OR_PAYMENT_RE.test(m));
    if (authText !== undefined) {
      // Fixed text only: the upstream may echo a masked or partial key that
      // redact() cannot recognize, and this message is logged.
      const category = BILLING_RE.test(authText) ? "billing" : "API key";
      throw new SubgraphError(
        "upstream_auth",
        `Subgraph endpoint ${host} refused the request (HTTP 200 with errors): ${category}`,
      );
    }
    const first = messages[0];
    const text = first ? redact(first, config.url, config.apiKey).slice(0, 300) : "unknown error";
    const more = body.errors.length > 1 ? ` (+${body.errors.length - 1} more)` : "";
    throw new SubgraphError("graphql", `Subgraph query failed: ${text}${more}`);
  }
  if (body?.data == null) {
    throw new SubgraphError("invalid_response", `Subgraph response from ${host} had no data`);
  }
  return body.data;
}

function errorCode(err: unknown): string | undefined {
  const pick = (e: unknown) =>
    e && typeof e === "object" && "code" in e && typeof e.code === "string" ? e.code : undefined;
  return pick(err) ?? pick(err instanceof Error ? err.cause : undefined);
}
