"use client";

import { usePathname } from "next/navigation";
import { tagFromPathname } from "@/lib/view/nav";
import styles from "./Header.module.css";

/** Plain GET form to /search; works without JavaScript. The client part only pre-fills the tag being viewed. */
export function SearchForm() {
  const current = tagFromPathname(usePathname()) ?? "";
  return (
    <form role="search" action="/search" method="get" className={styles.search}>
      <label htmlFor="site-search" className="sr-only">
        Search a hashtag
      </label>
      <input
        key={current}
        id="site-search"
        className={styles.input}
        type="search"
        name="q"
        defaultValue={current}
        placeholder="Search a hashtag"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        enterKeyHint="search"
        maxLength={200}
      />
      <button type="submit" className={styles.submit}>
        Search
      </button>
    </form>
  );
}
