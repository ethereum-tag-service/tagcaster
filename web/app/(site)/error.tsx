"use client";

import { useRouter } from "next/navigation";
import { startTransition } from "react";
import { BackToFeed } from "@/components/site/BackToFeed";
import styles from "@/app/detail.module.css";

// Last resort for errors the pages do not turn into a state of their own.
// Subgraph outages render in the page instead (see lib/view/load.ts).
export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter();
  // reset() alone re-renders the failed server payload; refresh fetches a new one.
  const retry = () =>
    startTransition(() => {
      router.refresh();
      reset();
    });
  return (
    <main id="main" className={styles.main}>
      <BackToFeed className={styles.back} />
      <h1 className={styles.message}>This page couldn&apos;t load.</h1>
      <p>
        <button type="button" onClick={retry}>
          Try again
        </button>
      </p>
    </main>
  );
}
