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
