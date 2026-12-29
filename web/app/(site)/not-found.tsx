import type { Metadata } from "next";
import { BackToFeed } from "@/components/site/BackToFeed";
import styles from "@/app/detail.module.css";

export const metadata: Metadata = { title: "Not found" };

// notFound() from a site page renders here, inside the (site) layout and its header. Unmatched URLs render
// app/not-found.tsx, which adds the header itself.
export default function NotFound() {
  return (
    <main id="main" className={styles.main}>
      <BackToFeed className={styles.back} />
      <h1 className={styles.message}>Page not found.</h1>
    </main>
  );
}
