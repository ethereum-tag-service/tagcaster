"use client";

import { usePathname } from "next/navigation";
import { hashtag } from "@/lib/view/format";
import { tagFromPathname } from "@/lib/view/nav";
import styles from "@/app/detail.module.css";

// not-found.tsx receives no params; the tag name comes from the path.
export function TagNotFoundMessage() {
  const name = tagFromPathname(usePathname());
  return (
    <h1 className={styles.message}>{name ? `No Tagcaster casts for ${hashtag(name)}.` : "No Tagcaster casts for this tag."}</h1>
  );
}
