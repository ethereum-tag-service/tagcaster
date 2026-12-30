import type { Metadata } from "next";
import styles from "@/app/detail.module.css";
import { ABOUT_DESCRIPTION, AboutArticle } from "@/components/site/AboutArticle";
import { pageMetadata } from "@/lib/site-metadata";

export const metadata: Metadata = pageMetadata("About", "/about", undefined, ABOUT_DESCRIPTION);

export default function AboutPage() {
  return (
    <main id="main" className={styles.main}>
      <AboutArticle />
    </main>
  );
}
