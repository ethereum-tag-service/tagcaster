import type { ReactNode } from "react";

/** External link that opens in a new tab, with a ↗ and a screen-reader note. */
export function NewTabLink({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  return (
    <a href={href} className={className} target="_blank" rel="noopener noreferrer">
      {children}
      <span aria-hidden="true"> ↗</span>
      <span className="sr-only"> (opens in new tab)</span>
    </a>
  );
}
