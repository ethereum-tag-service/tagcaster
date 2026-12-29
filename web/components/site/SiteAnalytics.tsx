"use client";

import { Analytics } from "@vercel/analytics/next";
import { usePathname } from "next/navigation";
import { isMiniPath, vercelBeforeSend } from "@/lib/site";

/**
 * Props for the Analytics component. Site pages: none, so @vercel/analytics/next computes the route as before. Mini app
 * pages: the route pinned to the pathname. On a page without dynamic params (/mini, /mini/about) its useRoute() builds
 * the route from the query string, replacing a path segment equal to a query value with the key
 * (/mini/about?ref=about gives /mini/[ref]); the script sends that route as `dp` with every event, and beforeSend
 * cannot see or change it.
 *
 * `route` is not in the component's public Props, but AnalyticsComponent spreads the props after its computed route
 * (@vercel/analytics 2.0.1, dist/next/index.mjs), so this one wins. components/site/__tests__ checks that.
 */
export function analyticsRouteProps(pathname: string | null): object {
  return pathname && isMiniPath(pathname) ? { route: pathname } : {};
}

/**
 * Vercel Web Analytics, mounted on every page by the root layout. Site pages: page views as before. Mini app pages: no
 * page views, only the "miniapp_open" event without query or fragment (vercelBeforeSend), with the route pinned to the
 * path (analyticsRouteProps).
 */
export function SiteAnalytics() {
  const pathname = usePathname();
  return <Analytics beforeSend={vercelBeforeSend} {...analyticsRouteProps(pathname)} />;
}
