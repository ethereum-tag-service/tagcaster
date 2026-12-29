import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { SITE_TITLE } from "@/lib/site";
import { MINI_ROBOTS } from "@/lib/site-metadata";
import { MINI_LINKS } from "@/lib/view/link-scheme";
import styles from "./mini.module.css";

// Every mini app page is noindex. Each page also sets its canonical link to the matching site page
// (miniPageMetadata); this covers the not-found and error pages, which have none.
export const metadata: Metadata = { robots: MINI_ROBOTS };

/**
 * The mini app's slim pages: no site header, nav or search, only this bar. The testnet notice comes from the root
 * layout. A separate route, not a layout switch after load: Farcaster can only be detected in the browser, and
 * swapping the chrome then would flash.
 */
export default function MiniLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <nav aria-label="Mini app" className={styles.bar}>
        <Link href={MINI_LINKS.home} className={styles.wordmark}>
          {SITE_TITLE}
        </Link>
        <Link href={MINI_LINKS.about} className={styles.barLink}>
          About
        </Link>
      </nav>
      {children}
    </>
  );
}
