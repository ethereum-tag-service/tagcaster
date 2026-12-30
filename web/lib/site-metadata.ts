/**
 * Page metadata for link previews (Open Graph, Twitter card). The images are
 * drawn by the `og` routes (see `lib/og-card.tsx`).
 */

import type { Metadata } from "next";
import { SITE_DESCRIPTION, SITE_TITLE } from "./site";

/**
 * Origin that absolute preview URLs are built on. `TAGCASTER_SITE_URL` wins;
 * a Vercel preview uses its own deployment URL so its images resolve; otherwise
 * the production site.
 */
export const SITE_URL =
  process.env.TAGCASTER_SITE_URL?.trim() ||
  (process.env.VERCEL_ENV === "preview" && process.env.VERCEL_URL
    ? `https://${process.env.VERCEL_URL}`
    : "https://tagcaster.app");

/** Path of the link-preview image for pages that are not about one tag or tagger (`app/og/route.tsx`). */
export const SITE_IMAGE_PATH = "/og";

/**
 * Version of the tag card design, sent as `?v=` on the two tag image URLs. Farcaster and X cache an image by its
 * URL, so a new value makes them fetch the new design. The routes ignore it. Bump it when the tag cards change.
 */
export const TAG_IMAGE_VERSION = "2";

/** Path of a tag's link-preview image (`app/(site)/tag/[name]/og/route.tsx`). */
export function tagImagePath(machineName: string): string {
  return `/tag/${encodeURIComponent(machineName)}/og?v=${TAG_IMAGE_VERSION}`;
}

/** Path of a tag's Farcaster embed image, 3:2 (`app/(site)/tag/[name]/og/miniapp/route.tsx`). */
export function tagMiniAppImagePath(machineName: string): string {
  return `/tag/${encodeURIComponent(machineName)}/og/miniapp?v=${TAG_IMAGE_VERSION}`;
}

/** Path of a tagger's link-preview image (`app/(site)/tagger/[address]/og/route.tsx`). */
export function taggerImagePath(address: string): string {
  return `/tagger/${address}/og`;
}

/**
 * The page title as a link preview shows it: the page's own title with the
 * site name, as the browser tab shows it (`layout.tsx` title template).
 */
export function shareTitle(title: string): string {
  return title === SITE_TITLE ? title : `${title} · ${SITE_TITLE}`;
}

/**
 * Title, description, canonical URL and the Open Graph / Twitter fields for one
 * page, image included. Next replaces a parent's `openGraph` whole, image and
 * all, so each page states every field.
 */
export function pageMetadata(
  title: string,
  path: string,
  imagePath: string = SITE_IMAGE_PATH,
  description: string = SITE_DESCRIPTION,
): Metadata {
  const full = shareTitle(title);
  const image = { url: imagePath, width: 1200, height: 630, alt: full, type: "image/png" };
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: { type: "website", siteName: SITE_TITLE, title: full, description, url: path, images: [image] },
    twitter: { card: "summary_large_image", title: full, description, images: [image] },
  };
}

/** Mini app pages are never indexed (`app/mini/layout.tsx` sets this too, for its not-found and error pages). */
export const MINI_ROBOTS: Metadata["robots"] = { index: false };

/**
 * Metadata for a mini app page: noindex, and the canonical link, Open Graph URL and preview image of the matching
 * site page (`sitePath`), so search engines and shares point at the site.
 */
export function miniPageMetadata(
  title: string,
  sitePath: string,
  imagePath: string = SITE_IMAGE_PATH,
  description: string = SITE_DESCRIPTION,
): Metadata {
  return { ...pageMetadata(title, sitePath, imagePath, description), robots: MINI_ROBOTS };
}
