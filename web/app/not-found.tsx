import type { Metadata } from "next";
import { SiteHeader } from "@/components/site/SiteHeader";
import SiteNotFound from "./(site)/not-found";

export const metadata: Metadata = { title: "Not found" };

// Unmatched URLs render here, in the root layout only (outside the (site) layout), so this adds the site header.
// notFound() from a site page uses app/(site)/not-found.tsx; from a mini app page, app/mini/not-found.tsx.
export default function NotFound() {
  return (
    <>
      <SiteHeader />
      <SiteNotFound />
    </>
  );
}
