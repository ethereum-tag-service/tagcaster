import type { Metadata } from "next";
import { BackToFeed } from "@/components/site/BackToFeed";
import { MINI_LINKS } from "@/lib/view/link-scheme";
import { MiniHead, SeeTopTagsLink } from "./MiniShell";
import styles from "./mini.module.css";

export const metadata: Metadata = { title: "Not found" };

/** Not-found inside the mini app: slim, with a link back to the mini app's home and the info button. */
export default function MiniNotFound() {
  return (
    <main id="main" className={styles.main}>
      <MiniHead>
        <BackToFeed className={styles.back} href={MINI_LINKS.home} label="Home" />
      </MiniHead>
      <h1 className={`${styles.title} ${styles.pageMessage}`}>Page not found.</h1>
      <SeeTopTagsLink />
    </main>
  );
}
