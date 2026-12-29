import { OG_SIZE } from "@/lib/og-card";
import { tagCardImage } from "@/lib/tag-og-image";

/** Link-preview image for a tag page (`tagImagePath`), 1200x630. */
export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  return tagCardImage((await params).name, OG_SIZE);
}
