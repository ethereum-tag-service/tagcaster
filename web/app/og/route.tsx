import { ImageResponse } from "next/og";
import { OG_CACHE_CONTROL, OG_SIZE, SiteCard, ogFonts } from "@/lib/og-card";

/** Link-preview image for every page that is not a tag or tagger page (`SITE_IMAGE_PATH`). */
export async function GET() {
  return new ImageResponse(<SiteCard />, {
    ...OG_SIZE,
    fonts: await ogFonts(),
    headers: { "Cache-Control": OG_CACHE_CONTROL },
  });
}
