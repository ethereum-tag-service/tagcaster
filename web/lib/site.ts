export const SITE_TITLE = "Tagcaster";
/** Tagcaster's line (owner, 2026-12-26), without its full stop: the home page's about-card heading. */
export const SITE_TAGLINE = "Hashtags on Farcaster, built on ETS";
export const SITE_DESCRIPTION =
  "Hashtags on Farcaster, built on ETS. Tagcaster writes casts with hashtags to the Ethereum Tag Service on Base Sepolia.";
export const REPO_URL = "https://github.com/ethereum-tag-service/tagcaster";
/** While false, the viewer hides every GitHub link. The repo is public. */
export const REPO_PUBLIC: boolean = true;
export const NEW_ISSUE_URL = `${REPO_URL}/issues/new/choose`;
export const ETS_URL = "https://ets.xyz";
export const FARCASTER_PROFILE_URL = "https://farcaster.xyz/tagcaster";
/** Forwarded by ImprovMX (tagcaster.app MX). */
export const FEEDBACK_EMAIL = "feedback@tagcaster.app";
/** Opens the Farcaster composer with "@tagcaster " filled in. */
export const FARCASTER_FEEDBACK_URL = `https://farcaster.xyz/~/compose?text=${encodeURIComponent("@tagcaster ")}`;
/** GA4 property "Tagcaster" (ETS account). Public: it is in every page's source. */
export const GA_MEASUREMENT_ID = "G-1EELYE4N6C";
/** Analytics run on the production deploy only (Vercel sets VERCEL_ENV), not on previews or local runs. */
export function analyticsEnabled(env: string | undefined = process.env.VERCEL_ENV): boolean {
  return env === "production";
}

/** Path the mini app's slim pages live under (`app/mini`). */
export const MINI_BASE = "/mini";
/** `/mini` and everything under it. Kept as a regex so the inline GA snippet can use the same test. */
const MINI_PATH_RE = /^\/mini(\/|$)/;

/** True for a mini app path. Analytics skip these pages until the mini app has its own allowed list of fields. */
export function isMiniPath(pathname: string): boolean {
  return MINI_PATH_RE.test(pathname);
}

/**
 * The inline GA4 snippet. gtag.js loads on every page (Search Console verifies the site by finding it in the
 * <head>), but the page view is configured only off the mini app paths, so mini app pages send GA nothing.
 */
export function gaConfigScript(measurementId: string = GA_MEASUREMENT_ID): string {
  return `window.dataLayer = window.dataLayer || [];
function gtag(){dataLayer.push(arguments);}
if (!${MINI_PATH_RE.toString()}.test(location.pathname)) {
gtag('js', new Date());
gtag('config', '${measurementId}');
}`;
}

/**
 * Vercel Web Analytics beforeSend: drops events from mini app pages (and any event whose URL does not parse),
 * passes every other event through unchanged.
 */
export function dropMiniAppEvents<T extends { url: string }>(event: T): T | null {
  let pathname: string;
  try {
    pathname = new URL(event.url).pathname;
  } catch {
    return null;
  }
  return isMiniPath(pathname) ? null : event;
}
