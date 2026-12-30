import "server-only";

// Verified Farcaster identity. Every personal read or write, data deletion, digest open and share attribution
// takes the Farcaster ID from verifyFarcasterAuth, never from the mini app's page context or the request body.
//
// The token is a Farcaster Quick Auth JWT (`sdk.quickAuth.getToken()` in the mini app; Sign in with Farcaster on
// the website exchanges its signature for the same kind of token). It arrives as `Authorization: Bearer <token>`.
// Its signature is checked against the Quick Auth server's JWKS by @farcaster/quick-auth, its `aud` against the
// configured domains (lib/auth/config.ts). The request's Host, X-Forwarded-Host and URL are never read.
//
// Tokens are never logged, and never put in an error or a refusal.

import { createClient, decodeJwt, Errors, type Client } from "@farcaster/quick-auth";
import { authDomains } from "./config";

/** Why a request carries no verified Farcaster ID. */
export type AuthRefusalReason =
  /** No `Authorization: Bearer` header. */
  | "missing"
  /** Not a JWT, or its payload is not JSON. */
  | "malformed"
  /** Bad signature, unknown key, wrong issuer, or a claim the check refuses. */
  | "invalid"
  /** Past its `exp`. */
  | "expired"
  /** Its `aud` is not one of the configured domains. */
  | "wrong_audience"
  /** The check could not run (Quick Auth keys unreachable, no domain configured). Not the caller's fault. */
  | "unavailable";

export type AuthRefusal = {
  ok: false;
  reason: AuthRefusalReason;
  /** 401 when the token is at fault, 503 when the check could not run. */
  status: 401 | 503;
};

/**
 * `issuedAt`: the verified Quick Auth token's `iat` (seconds), when it has one. POST /api/session uses it to refuse an
 * old token. Absent for a session token (lib/auth/session.ts verifyPersonAuth).
 */
export type AuthResult = { ok: true; fid: number; issuedAt?: number } | AuthRefusal;

export type VerifyFarcasterAuthOptions = {
  /** Allowed audiences. Default: `authDomains()`. */
  domains?: readonly string[];
  /** Quick Auth client. Default: the library's client for https://auth.farcaster.xyz. */
  client?: Pick<Client, "verifyJwt">;
};

/** Quick Auth tokens are a few hundred bytes; anything far larger is refused before parsing. */
const MAX_TOKEN_LENGTH = 4096;
const JWT_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const BEARER_RE = /^Bearer[ ]+(\S+)[ ]*$/i;

/** jose error codes that mean the token itself is bad (not that the check could not run). */
const INVALID_TOKEN_CODES = new Set([
  "ERR_JWS_INVALID",
  "ERR_JWS_SIGNATURE_VERIFICATION_FAILED",
  "ERR_JWT_INVALID",
  "ERR_JWT_CLAIM_VALIDATION_FAILED",
  "ERR_JWKS_NO_MATCHING_KEY",
  "ERR_JWKS_MULTIPLE_MATCHING_KEYS",
  "ERR_JOSE_ALG_NOT_ALLOWED",
  "ERR_JOSE_NOT_SUPPORTED",
]);

let defaultClient: Client | undefined;

function refuse(reason: AuthRefusalReason): AuthRefusal {
  return { ok: false, reason, status: reason === "unavailable" ? 503 : 401 };
}

/** The bearer token of an Authorization header, or null. Exported for tests. */
export function bearerToken(header: string | null): string | null {
  if (!header) return null;
  const match = BEARER_RE.exec(header);
  return match ? match[1] : null;
}

function isFid(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

/**
 * The verified Farcaster ID of the request's user, or a refusal.
 *
 * Reads only the `Authorization` header. The token's `aud` must equal one of `domains` exactly; the request's own
 * host plays no part. A token that is malformed, expired or for another domain is refused before any network call.
 */
export async function verifyFarcasterAuth(
  request: Pick<Request, "headers">,
  options: VerifyFarcasterAuthOptions = {},
): Promise<AuthResult> {
  const token = bearerToken(request.headers.get("authorization"));
  if (!token) return refuse("missing");
  if (token.length > MAX_TOKEN_LENGTH || !JWT_RE.test(token)) return refuse("malformed");

  let claims: { aud?: unknown; exp?: unknown };
  try {
    claims = decodeJwt(token);
  } catch {
    return refuse("malformed");
  }

  // Unverified claims, used only to refuse early and to pick which configured domain to verify against.
  const domains = options.domains ?? authDomains();
  if (domains.length === 0) {
    console.error("[auth] no Quick Auth domain is configured");
    return refuse("unavailable");
  }
  const aud = claims.aud;
  if (typeof aud !== "string" || !domains.includes(aud)) return refuse("wrong_audience");
  if (typeof claims.exp !== "number") return refuse("invalid");
  if (claims.exp * 1000 <= Date.now()) return refuse("expired");

  const client = options.client ?? (defaultClient ??= createClient());
  let payload: { sub?: unknown; aud?: unknown; exp?: unknown; iat?: unknown };
  try {
    payload = await client.verifyJwt({ token, domain: aud });
  } catch (error) {
    const code = errorCode(error);
    if (code === "ERR_JWT_EXPIRED") return refuse("expired");
    if (error instanceof Errors.InvalidTokenError || (code && INVALID_TOKEN_CODES.has(code))) {
      return refuse("invalid");
    }
    // Name and code only: a message could carry request details.
    console.error(`[auth] Quick Auth check failed: ${(error as Error | null)?.name ?? "Error"}${code ? ` (${code})` : ""}`);
    return refuse("unavailable");
  }

  if (payload.aud !== aud || typeof payload.exp !== "number" || !isFid(payload.sub)) return refuse("invalid");
  return typeof payload.iat === "number" && Number.isFinite(payload.iat)
    ? { ok: true, fid: payload.sub, issuedAt: payload.iat }
    : { ok: true, fid: payload.sub };
}
