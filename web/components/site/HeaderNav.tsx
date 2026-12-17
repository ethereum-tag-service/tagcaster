"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { activeNav, NAV } from "@/lib/view/nav";
import styles from "./Header.module.css";

export function HeaderNav() {
  const pathname = usePathname();
  const active = activeNav(pathname);
  return (
    <nav aria-label="Main" className={styles.nav}>
      {NAV.map(({ item, href, label }) => (
        <Link
          key={item}
          href={href}
          className={styles.navLink}
          // On a single tag's page, "Tags" is the section, not the current page.
          aria-current={active === item && (item !== "tags" || pathname === "/tags") ? "page" : undefined}
          data-active={active === item ? "true" : undefined}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
