import type { Metadata } from "next";
import { BackToFeed } from "@/components/site/BackToFeed";
import styles from "../../detail.module.css";
import { TagNotFoundMessage } from "./TagNotFoundMessage";

export const metadata: Metadata = { title: "Tag not found" };

export default function TagNotFound() {
  return (
    <main id="main" className={styles.main}>
      <BackToFeed className={styles.back} />
      <TagNotFoundMessage />
    </main>
  );
}
