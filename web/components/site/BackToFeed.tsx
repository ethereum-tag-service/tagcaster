import Link from "next/link";

/** Back link at the top of a detail page: the site feed by default; the mini app passes its own home. */
export function BackToFeed({ className, href = "/", label = "Feed" }: { className?: string; href?: string; label?: string }) {
  return (
    <Link href={href} className={className}>
      {`← ${label}`}
    </Link>
  );
}
