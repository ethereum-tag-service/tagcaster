import type { Metadata } from "next";
import { BackToFeed } from "@/components/site/BackToFeed";
import { TagNotFound } from "@/app/mini/TagNotFound";
import detail from "@/app/detail.module.css";
import { MINI_LINKS } from "@/lib/view/link-scheme";
import styles from "../../mini.module.css";

export const metadata: Metadata = { title: "Not found" };

/**
 * Not-found for a slim tag page: the tag has no records (or the name or cursor is invalid). The response stays a 404.
 * A followed tag with no records shows 'No casts yet' with the unfollow button (TagNotFound); every other case the
 * mini app's plain not-found. A subgraph outage never comes here: the page shows its error state.
 */
export default function MiniTagNotFound() {
  return (
    <main id="main" className={styles.main}>
      <BackToFeed className={detail.back} href={MINI_LINKS.home} label="Top tags" />
      <TagNotFound titleClassName={`${styles.title} ${styles.tagTitle}`} messageClassName={detail.message} />
    </main>
  );
}
