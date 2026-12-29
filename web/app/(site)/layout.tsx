import type { ReactNode } from "react";
import { SiteHeader } from "@/components/site/SiteHeader";

/** Site pages: the site header (wordmark, nav, search) above the page. The mini app (`app/mini`) has none. */
export default function SiteLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      {children}
    </>
  );
}
