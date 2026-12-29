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

export const MINI_LINKS: LinkScheme = {
  home: MINI_BASE,
  about: `${MINI_BASE}/about`,
  tagHref: miniTagHref,
  taggerHref: (address) => siteUrl(taggerHref(address)),
};
