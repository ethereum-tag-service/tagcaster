import Link from "next/link";

export function BackToFeed({ className }: { className?: string }) {
  return (
    <Link href="/" className={className}>
      ← Feed
    </Link>
  );
}
