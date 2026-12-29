"use client";

import { Analytics } from "@vercel/analytics/next";
import { dropMiniAppEvents } from "@/lib/site";

/** Vercel Web Analytics for site pages. Mini app pages send nothing (dropMiniAppEvents). */
export function SiteAnalytics() {
  return <Analytics beforeSend={dropMiniAppEvents} />;
}
