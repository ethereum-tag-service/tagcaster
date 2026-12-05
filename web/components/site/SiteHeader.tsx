import Link from "next/link";
import { SITE_TITLE } from "@/lib/site";
import styles from "./Header.module.css";
import { HeaderNav } from "./HeaderNav";
import { SearchForm } from "./SearchForm";

export function SiteHeader() {
  return (
    <header className={styles.header}>
      <div className={styles.inner}>
        <div className={styles.top}>
          <Link href="/" className={styles.wordmark}>
            {SITE_TITLE}
          </Link>
          <span className={styles.network}>Base Sepolia</span>
        </div>
        <HeaderNav />
        <SearchForm />
      </div>
    </header>
  );
}
