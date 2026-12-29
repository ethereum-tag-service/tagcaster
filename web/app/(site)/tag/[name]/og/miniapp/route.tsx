import { OG_MINIAPP_SIZE } from "@/lib/og-card";
import { tagCardImage } from "@/lib/tag-og-image";

/** The Farcaster mini app embed image for a tag page (`tagMiniAppImagePath`), 1200x800 (3:2). */
export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  return tagCardImage((await params).name, OG_MINIAPP_SIZE);
}
