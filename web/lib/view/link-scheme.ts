// Where a page's internal links point. Pure; reads SITE_URL only.
//
// Site pages use SITE_LINKS: relative paths, as before. Mini app pages use MINI_LINKS: tags and about stay on the
// slim /mini pages; taggers and the full feed open the site (absolute SITE_URL), which the mini app does not copy.

import { MINI_BASE } from "@/lib/site";
import { SITE_URL } from "@/lib/site-metadata";

export type LinkScheme = {
  /** The scheme's home page. */
  home: string;
  about: string;
  tagHref: (machineName: string) => string;
  taggerHref: (address: string) => string;
};

/** A site tag page path. */
export function tagHref(machineName: string): string {
  return `/tag/${encodeURIComponent(machineName)}`;
}

/** A site tagger page path. */
export function taggerHref(address: string): string {
  return `/tagger/${address}`;
}

/** A slim tag page path. */
export function miniTagHref(machineName: string): string {
  return `${MINI_BASE}${tagHref(machineName)}`;
}

/** A site path as an absolute URL on SITE_URL. */
export function siteUrl(path: string): string {
  return new URL(path, SITE_URL).toString();
}

export const SITE_LINKS: LinkScheme = {
  home: "/",
  about: "/about",
  tagHref,
  taggerHref,
};

/**
 * The mini home opened on its Top tags tab ("See top tags", "Find a tag to follow"). The home reads it once in the
 * browser (homeTabParam); the server page ignores the query, and the canonical link stays /mini. "← Home" is plain /mini.
 */
const MINI_TOP_TAGS = `${MINI_BASE}?tab=top`;

export const MINI_LINKS: LinkScheme & { topTags: string } = {
  home: MINI_BASE,
  about: `${MINI_BASE}/about`,
  topTags: MINI_TOP_TAGS,
  tagHref: miniTagHref,
  taggerHref: (address) => siteUrl(taggerHref(address)),
};

/** The tab a mini home URL asks for: "top" for `?tab=top`; anything else (no value, unknown values) is null. */
export function homeTabParam(search: string): "top" | null {
  return new URLSearchParams(search).get("tab") === "top" ? "top" : null;
}
