import type { Metadata } from "next";
import { BackToFeed } from "@/components/site/BackToFeed";
import styles from "../../detail.module.css";

export const metadata: Metadata = { title: "Tagger not found" };

export default function TaggerNotFound() {
  return (
    <main id="main" className={styles.main}>
      <BackToFeed className={styles.back} />
      <h1 className={styles.message}>Not a valid tagger address.</h1>
    </main>
  );
}
