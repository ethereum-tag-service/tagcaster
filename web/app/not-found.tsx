import type { Metadata } from "next";
import { BackToFeed } from "@/components/site/BackToFeed";
import styles from "./detail.module.css";

export const metadata: Metadata = { title: "Not found" };

export default function NotFound() {
  return (
    <main id="main" className={styles.main}>
      <BackToFeed className={styles.back} />
      <h1 className={styles.message}>Page not found.</h1>
    </main>
  );
}
