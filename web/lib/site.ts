import { isMiniAppOpen, MINIAPP_OPEN_EVENT, withoutQuery } from "@/lib/mini/analytics";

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
/**
 * The mini app's Universal Link (https://miniapps.farcaster.xyz/docs/guides/urls): `https://farcaster.xyz/miniapps/
 * <app-id>/<app-slug>`, copied from farcaster.xyz/~/developers ("Copy link to mini app"); the id has no other source.
 * null until the owner provides it: the site's about page then shows no "Open in Farcaster" button.
 */
export const MINIAPP_URL: string | null = null;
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

/**
 * True for a mini app path. These pages send no page views; their one event is "miniapp_open"
 * (lib/mini/analytics.ts).
 */
export function isMiniPath(pathname: string): boolean {
  return MINI_PATH_RE.test(pathname);
}

/**
 * The inline GA4 snippet. gtag.js loads on every page (Search Console verifies the site by finding it in the
 * <head>), but gtag is configured only off the mini app paths: mini app pages send GA no page view and no
 * enhanced-measurement event. GA receives nothing from them.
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
 * Vercel Web Analytics beforeSend. Site events pass through unchanged. On mini app pages it drops page views and
 * every custom event except "miniapp_open" with allowed fields (isMiniAppOpen); that one goes with the URL cut to
 * origin and path and a payload rebuilt from the two fields. Events whose URL does not parse are dropped.
 *
 * The Vercel script hands beforeSend `{ type, url, payload }` and sends the returned url and payload. Its types
 * declare only `type` and `url`: a script without `payload` gets every mini app event dropped.
 */
export function vercelBeforeSend<T extends { type: string; url: string }>(event: T): T | null {
  let pathname: string;
  try {
    pathname = new URL(event.url).pathname;
  } catch {
    return null;
  }
  if (!isMiniPath(pathname)) return event;
  if (event.type !== "event") return null;
  const payload = (event as { payload?: unknown }).payload as { name?: unknown; data?: unknown } | undefined;
  if (!payload || payload.name !== MINIAPP_OPEN_EVENT || !isMiniAppOpen(payload.data)) return null;
  const url = withoutQuery(event.url);
  if (!url) return null;
  const { surface, entry } = payload.data;
  return { ...event, url, payload: { name: MINIAPP_OPEN_EVENT, data: { surface, entry } } };
}
