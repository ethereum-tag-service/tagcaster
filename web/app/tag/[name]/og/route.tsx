import { ImageResponse } from "next/og";
import { OG_CACHE_CONTROL, OG_SIZE, TagCard, ogFonts } from "@/lib/og-card";
import { getTag, normalizeMachineName, type TagInfo } from "@/lib/subgraph";
import { decodeSegment } from "@/lib/view/params";

/**
 * Link-preview image for a tag page (`tagImagePath`): the tag as ETS shows it,
 * and its coin mark. When the subgraph is not reachable, the URL's name and no
 * mark: a preview never fails on a subgraph outage.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const raw = decodeSegment((await params).name);
  let machineName: string;
  try {
    machineName = normalizeMachineName(raw);
  } catch {
    return new Response("Not found", { status: 404 });
  }
  let info: TagInfo | null = null;
  try {
    info = await getTag(machineName);
  } catch (error) {
    console.error(`[viewer] tag card: ${error instanceof Error ? error.message : "subgraph error"}`);
  }
  const display = (info?.displayVersion ?? raw.trim()).replace(/^#/, "");
  return new ImageResponse(<TagCard display={display} hasCoin={info?.coin != null} />, {
    ...OG_SIZE,
    fonts: await ogFonts(),
    headers: { "Cache-Control": OG_CACHE_CONTROL },
  });
}
