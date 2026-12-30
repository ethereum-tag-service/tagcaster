import type { Metadata } from "next";
import { ABOUT_DESCRIPTION, AboutArticle } from "@/components/site/AboutArticle";
import { BackToFeed } from "@/components/site/BackToFeed";
import detail from "@/app/detail.module.css";
import { DeleteMyData } from "@/app/mini/DeleteMyData";
import { miniPageMetadata } from "@/lib/site-metadata";
import { MINI_LINKS } from "@/lib/view/link-scheme";
import styles from "../mini.module.css";

export const metadata: Metadata = miniPageMetadata("About", "/about", undefined, ABOUT_DESCRIPTION);

/** The about page inside the mini app (its info page), with the delete control. */
export default function MiniAboutPage() {
  return (
    <main id="main" className={styles.main}>
      <BackToFeed className={detail.back} href={MINI_LINKS.home} label="Top tags" />
      <div className={styles.feed}>
        <AboutArticle miniApp topTagsHref={MINI_LINKS.home} deleteControl={<DeleteMyData />} />
      </div>
    </main>
  );
}
