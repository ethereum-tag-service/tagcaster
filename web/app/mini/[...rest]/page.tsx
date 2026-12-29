import { notFound } from "next/navigation";

// Any other /mini path: the mini app's own not-found (app/mini/not-found.tsx), not the site's, which has the site
// header.
export default function MiniUnknownPage() {
  notFound();
}
