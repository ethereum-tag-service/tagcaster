import "server-only";

// The hosts a Farcaster Quick Auth token may be issued to (its `aud`). Read from
// config only: never from the request's Host, X-Forwarded-Host or URL.

import { SITE_URL } from "@/lib/site-metadata";

/** A bare hostname, optionally with a port: no scheme, path, userinfo or wildcard. */
const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::\d{1,5})?$/;

/** True for a value `TAGCASTER_AUTH_DOMAINS` accepts: a lowercase hostname, optionally with a port. */
export function isAuthDomain(value: string): boolean {
  return value.length <= 259 && DOMAIN_RE.test(value);
}

/**
 * The allowed audiences, lowercase, without duplicates:
 *
 * - the host of `siteUrl` (`SITE_URL`: `TAGCASTER_SITE_URL`, a Vercel preview's own deployment URL, or
 *   https://tagcaster.app), and
 * - each entry of `TAGCASTER_AUTH_DOMAINS` (comma-separated hostnames, for a preview opened on another host).
 *
 * An entry that is not a bare hostname is left out, with a warning that names it.
 */
export function authDomains(
  env: Readonly<Record<string, string | undefined>> = process.env,
  siteUrl: string = SITE_URL,
): string[] {
  const domains = new Set<string>();
  try {
    domains.add(new URL(siteUrl).host.toLowerCase());
  } catch {
    console.warn("[auth] site URL does not parse; its host is not an allowed Quick Auth domain");
  }
  for (const raw of (env.TAGCASTER_AUTH_DOMAINS ?? "").split(",")) {
    const entry = raw.trim().toLowerCase();
    if (!entry) continue;
    if (isAuthDomain(entry)) {
      domains.add(entry);
    } else {
      console.warn(`[auth] TAGCASTER_AUTH_DOMAINS entry ${JSON.stringify(entry)} is not a hostname; left out`);
    }
  }
  return [...domains];
}
