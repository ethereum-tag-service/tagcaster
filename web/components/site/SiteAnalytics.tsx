"use client";

import { Analytics } from "@vercel/analytics/next";
import { vercelBeforeSend } from "@/lib/site";

/**
 * Vercel Web Analytics, mounted on every page by the root layout. Site pages: page views as before. Mini app pages: no
 * page views, only the "miniapp_open" event without query or fragment (vercelBeforeSend).
 */
export function SiteAnalytics() {
  return <Analytics beforeSend={vercelBeforeSend} />;
}
