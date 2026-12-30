import type { Metadata } from "next";
import { Suspense } from "react";
import { SITE_TITLE } from "@/lib/site";
import { miniPageMetadata } from "@/lib/site-metadata";
import { FollowingHome } from "./FollowingHome";
import { TopTags } from "./TopTags";
import styles from "./mini.module.css";

// Rendered per request so a subgraph outage cannot fail `next build`.
export const dynamic = "force-dynamic";

// The site home is the canonical page; its title has no "· Tagcaster" suffix.
export const metadata: Metadata = { ...miniPageMetadata(SITE_TITLE, "/"), title: { absolute: SITE_TITLE } };

/**
 * The mini app's home. Inside Farcaster with at least one follow it opens on the Following timeline (FollowingHome,
 * loaded in the browser through the authenticated /api/following); otherwise the tag list (TopTags: every tag, most
 * used first), each opening its slim tag page. The page itself is the same for everyone: nothing personal is rendered
 * on the server.
 */
export default function MiniHome() {
  return (
    <main id="main" className={styles.main}>
      <FollowingHome
        topTags={
          <Suspense fallback={<p className={styles.quiet}>Loading tags…</p>}>
            <TopTags />
          </Suspense>
        }
      />
    </main>
  );
}
