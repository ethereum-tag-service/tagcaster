"use client";

import { useRouter } from "next/navigation";
import { startTransition } from "react";
import { BackToFeed } from "@/components/site/BackToFeed";
import { MINI_BASE } from "@/lib/site";
import { MiniHead } from "./MiniShell";
import styles from "./mini.module.css";

// The mini app's last resort, as app/(site)/error.tsx is the site's: slim, with a link back to the mini app's home.
export default function MiniErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter();
  // reset() alone re-renders the failed server payload; refresh fetches a new one.
  const retry = () =>
    startTransition(() => {
      router.refresh();
      reset();
    });
  return (
    <main id="main" className={styles.main}>
      <MiniHead>
        <BackToFeed className={styles.back} href={MINI_BASE} label="Home" />
      </MiniHead>
      <h1 className={`${styles.title} ${styles.pageMessage}`}>This page couldn&apos;t load.</h1>
      <button type="button" className={styles.button} onClick={retry}>
        Try again
      </button>
    </main>
  );
}
