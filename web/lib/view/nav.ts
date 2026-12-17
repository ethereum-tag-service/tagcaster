import { decodeSegment } from "./params";

export type NavItem = "feed" | "tags" | "about";

export const NAV: { item: NavItem; href: string; label: string }[] = [
  { item: "feed", href: "/", label: "Feed" },
  { item: "tags", href: "/tags", label: "Tags" },
  { item: "about", href: "/about", label: "About" },
];

/** The nav item for a pathname, or null (tagger pages, 404s). */
export function activeNav(pathname: string | null): NavItem | null {
  if (pathname === "/") return "feed";
  if (pathname === "/tags" || pathname?.startsWith("/tag/")) return "tags";
  if (pathname === "/about") return "about";
  return null;
}

/** The tag name in a /tag/<name> pathname, decoded; null elsewhere. */
export function tagFromPathname(pathname: string | null): string | null {
  const m = pathname?.match(/^\/tag\/([^/]+)\/?$/);
  return m ? decodeSegment(m[1]) : null;
}
