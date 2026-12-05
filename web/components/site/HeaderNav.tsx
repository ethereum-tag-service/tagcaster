"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { activeNav, NAV } from "@/lib/view/nav";
import styles from "./Header.module.css";

export function HeaderNav() {
  const active = activeNav(usePathname());
  return (
    <nav aria-label="Main" className={styles.nav}>
      {NAV.map(({ item, href, label }) => (
        <Link
          key={item}
          href={href}
          className={styles.navLink}
          // "Tags" points into the feed page, so only Feed and About are the current page.
          aria-current={active === item && item !== "tags" ? "page" : undefined}
          data-active={active === item ? "true" : undefined}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
