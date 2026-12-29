import type { Metadata } from "next";
import { BackToFeed } from "@/components/site/BackToFeed";
import detail from "@/app/detail.module.css";
import { MINI_LINKS } from "@/lib/view/link-scheme";
import styles from "./mini.module.css";

export const metadata: Metadata = { title: "Not found" };

/** Not-found inside the mini app: slim, with a link back to the mini app's home. */
export default function MiniNotFound() {
  return (
    <main id="main" className={styles.main}>
      <BackToFeed className={detail.back} href={MINI_LINKS.home} label="Top tags" />
      <h1 className={detail.message}>Page not found.</h1>
    </main>
  );
}
