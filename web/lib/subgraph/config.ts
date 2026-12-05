import "server-only";

// Reads SUBGRAPH_URL, SUBGRAPH_API_KEY and TAGCASTER_CHANNEL_ADDRESS; a client
// import fails the build.

import { SubgraphError } from "./errors";

export const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** The only host the API key is ever sent to, and only over https on the default port. */
export const GATEWAY_HOST = "gateway.thegraph.com";

/** A Graph API key as a URL path segment (the gateway's legacy `/api/<key>/…` form). */
const GRAPH_KEY_SEGMENT = /^[0-9a-f]{32}$/i;

export type SubgraphConfig = {
  /** GraphQL endpoint. Never carries an API key (config rejects one in the path). */
  url: string;
  /**
   * Sent as `Authorization: Bearer <key>`, only when `url` is the gateway.
   * Null for every other endpoint. Never logged, cached in plain form, or put
   * in an error message.
   */
  apiKey: string | null;
  /** Tagcaster ETSChannel address, lowercase (the subgraph stores ids lowercase). */
  channel: string;
};

/** True for an `https:` URL whose host is exactly the gateway, on the default port. */
export function isGatewayUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.host === GATEWAY_HOST;
  } catch {
    return false;
  }
}

/**
 * Read the viewer's subgraph settings. Throws SubgraphError("config").
 *
 * - SUBGRAPH_URL is key-free. A URL on any host with a key-shaped path segment
 *   or userinfo is refused: Next logs raw fetch input, and a key there would
 *   land in those logs.
 * - The gateway (`https://gateway.thegraph.com/…`) requires SUBGRAPH_API_KEY.
 *   Any other `gateway.thegraph.com` form (http, another port) is refused.
 * - For any other endpoint (Studio, a local graph-node) SUBGRAPH_API_KEY is
 *   ignored and no Authorization header is sent.
 *
 * Messages name variables, never their values.
 */
export function readSubgraphConfig(env: Readonly<Record<string, string | undefined>> = process.env): SubgraphConfig {
  const url = env.SUBGRAPH_URL?.trim();
  if (!url) {
    throw new SubgraphError("config", "SUBGRAPH_URL is not set");
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new SubgraphError("config", "SUBGRAPH_URL is not a valid URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new SubgraphError("config", "SUBGRAPH_URL must be an http(s) URL");
  }

  // Any host: a key-shaped path segment or userinfo would reach Next's fetch logs.
  if (parsed.username || parsed.password || parsed.pathname.split("/").some((s) => GRAPH_KEY_SEGMENT.test(s))) {
    throw new SubgraphError("config", "SUBGRAPH_URL must not carry an API key; set SUBGRAPH_API_KEY instead");
  }

  let apiKey: string | null = null;
  if (parsed.hostname === GATEWAY_HOST) {
    if (!isGatewayUrl(url)) {
      throw new SubgraphError("config", `SUBGRAPH_URL for ${GATEWAY_HOST} must be https on the default port`);
    }
    apiKey = env.SUBGRAPH_API_KEY?.trim() || null;
    if (!apiKey) {
      throw new SubgraphError("config", `SUBGRAPH_API_KEY is not set (required for ${GATEWAY_HOST})`);
    }
  }

  const channel = env.TAGCASTER_CHANNEL_ADDRESS?.trim();
  if (!channel) {
    throw new SubgraphError("config", "TAGCASTER_CHANNEL_ADDRESS is not set");
  }
  if (!ADDRESS_RE.test(channel)) {
    throw new SubgraphError("config", "TAGCASTER_CHANNEL_ADDRESS is not a 0x-prefixed 20-byte address");
  }

  return { url, apiKey, channel: channel.toLowerCase() };
}
