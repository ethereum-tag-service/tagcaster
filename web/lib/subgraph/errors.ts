// SERVER-ONLY. Part of the subgraph data layer; do not import from client components.

export type SubgraphErrorCode =
  | "config" // a required env var is missing or malformed
  | "invalid_input" // a caller passed a bad cursor, address or tag name
  | "network" // fetch threw before a response arrived
  | "timeout" // the request ran past the deadline
  | "http" // the endpoint answered with a non-200 status
  | "upstream_auth" // the endpoint refused the API key or its billing (gateway: HTTP 200 with auth/payment `errors`, or 401/402/403)
  | "graphql" // the response carried a GraphQL `errors` array
  | "invalid_response"; // the body was not JSON or had no `data`

/**
 * Every failure in the subgraph layer. Messages never contain the full
 * SUBGRAPH_URL or the SUBGRAPH_API_KEY value: at most the endpoint host
 * appears, and upstream text passes through `redact` first.
 */
export class SubgraphError extends Error {
  readonly code: SubgraphErrorCode;
  readonly status?: number;

  constructor(code: SubgraphErrorCode, message: string, options?: { status?: number }) {
    super(message);
    this.name = "SubgraphError";
    this.code = code;
    if (options?.status !== undefined) this.status = options.status;
  }
}

/** The host of an endpoint URL, for messages. Never the path or query. */
export function endpointLabel(url: string): string {
  try {
    return new URL(url).host || "subgraph";
  } catch {
    return "subgraph";
  }
}

/**
 * Remove the API key value, the endpoint URL, its path and its query from text
 * that came back from the server or the runtime. The key goes first: an
 * upstream can echo it bare, outside any URL.
 */
export function redact(text: string, url: string, apiKey?: string | null): string {
  let out = apiKey ? text.split(apiKey).join("<redacted-key>") : text;
  out = out.split(url).join("<subgraph-url>");
  try {
    const parsed = new URL(url);
    for (const part of [parsed.pathname, parsed.search]) {
      if (part.length > 1) out = out.split(part).join("<redacted>");
    }
  } catch {
    // Not a URL: the full-string replacement above is all we can do.
  }
  return out;
}
