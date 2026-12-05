"use client";

import { usePathname } from "next/navigation";
import { hashtag } from "@/lib/view/format";
import { tagFromPathname } from "@/lib/view/nav";
import styles from "../../detail.module.css";

// not-found.tsx receives no params; the tag name comes from the path.
export function TagNotFoundMessage() {
  const name = tagFromPathname(usePathname());
  return (
    <h1 className={styles.message}>{name ? `No Tagcaster records for ${hashtag(name)}.` : "No Tagcaster records for this tag."}</h1>
  );
}
