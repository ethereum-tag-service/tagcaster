import type { Metadata } from "next";
import { Suspense } from "react";
import { SITE_TITLE } from "@/lib/site";
import { miniPageMetadata } from "@/lib/site-metadata";
import { getTopTags } from "@/lib/subgraph";
import { hashtag } from "@/lib/view/format";
import { MINI_LINKS, siteUrl } from "@/lib/view/link-scheme";
import { loadSubgraph } from "@/lib/view/load";
import { plural, windowNote } from "@/lib/view/totals";
import { FollowingHome } from "./FollowingHome";
import { TopTagFollow } from "./TopTagFollow";
import styles from "./mini.module.css";

// Rendered per request so a subgraph outage cannot fail `next build`.
export const dynamic = "force-dynamic";

// The site home is the canonical page; its title has no "· Tagcaster" suffix.
export const metadata: Metadata = { ...miniPageMetadata(SITE_TITLE, "/"), title: { absolute: SITE_TITLE } };

const TOP_TAGS = 20;

/**
 * The mini app's home. Inside Farcaster with at least one follow it opens on the Following timeline (FollowingHome,
 * loaded in the browser through the authenticated /api/following); otherwise the top tags, each opening its slim tag
 * page. The page itself is the same for everyone: nothing personal is rendered on the server.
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
      <a href={siteUrl("/")} className={styles.site}>
        Full feed on tagcaster.app <span aria-hidden="true">↗</span>
      </a>
    </main>
  );
}

async function TopTags() {
  const top = await loadSubgraph("top tags", () => getTopTags(TOP_TAGS));
  if (!top.ok) return <p className={styles.quiet}>Couldn&apos;t load tags from the ETS subgraph right now.</p>;
  if (top.value.tags.length === 0) return <p className={styles.quiet}>No tags yet.</p>;
  const note = windowNote(top.value);
  return (
    <>
      {note ? <p className={styles.note}>{note}</p> : null}
      <ol className={styles.tags}>
        {top.value.tags.map((t) => (
          <li key={t.id}>
            <a href={MINI_LINKS.tagHref(t.machineName)}>{hashtag(t.display)}</a>
            <span className={styles.count}>{plural(t.recordCount, "record", "records")}</span>
            <TopTagFollow tag={{ display: t.display.replace(/^#/, ""), machineName: t.machineName }} />
          </li>
        ))}
      </ol>
    </>
  );
}
