// The shape of a Tagcaster session token (tagcaster-88r.52). Client-safe: the mini app checks a stored token with it,
// and the server checks a bearer token with it before any database call.
//
// A session token is "tcs_" followed by 32 random bytes in base64url (43 characters, no padding). The prefix and the
// missing dots mean it can never be mistaken for a Quick Auth JWT (three dot-separated parts), and a JWT can never pass
// as a session token.

export const SESSION_TOKEN_PREFIX = "tcs_";

const SESSION_TOKEN_RE = /^tcs_[A-Za-z0-9_-]{43}$/;

/** True for a string shaped like a session token. Says nothing about whether the session exists. */
export function isSessionToken(value: unknown): value is string {
  return typeof value === "string" && SESSION_TOKEN_RE.test(value);
}

/** True for a bearer token that claims to be a session token (the prefix), well formed or not. */
export function claimsSessionToken(value: string): boolean {
  return value.startsWith(SESSION_TOKEN_PREFIX);
}
