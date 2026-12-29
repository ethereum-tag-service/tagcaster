import type { Metadata } from "next";
import styles from "@/app/detail.module.css";
import { ABOUT_DESCRIPTION, AboutArticle } from "@/components/site/AboutArticle";
import { pageMetadata } from "@/lib/site-metadata";

// Per request: the channel address comes from runtime env.
export const dynamic = "force-dynamic";

export const metadata: Metadata = pageMetadata("About", "/about", undefined, ABOUT_DESCRIPTION);

export default function AboutPage() {
  return (
    <main id="main" className={styles.main}>
      <AboutArticle />
    </main>
  );
}
