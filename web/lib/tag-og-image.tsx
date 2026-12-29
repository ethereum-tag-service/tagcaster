import { ImageResponse } from "next/og";
import { OG_CACHE_CONTROL, TagCard, ogFonts } from "@/lib/og-card";
import { getTag, normalizeMachineName, type TagInfo } from "@/lib/subgraph";
import { decodeSegment } from "@/lib/view/params";

/**
 * A tag's card image at `size`: the tag as ETS shows it, and its coin mark. When the subgraph is not reachable, the
 * URL's name and no mark: the image never fails on a subgraph outage. 404 for a name ETS would not accept.
 * Used by `/tag/[name]/og` (link previews) and `/tag/[name]/og/miniapp` (the Farcaster embed, 3:2).
 */
export async function tagCardImage(
  rawSegment: string,
  size: { readonly width: number; readonly height: number },
): Promise<Response> {
  const raw = decodeSegment(rawSegment);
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
    ...size,
    fonts: await ogFonts(),
    headers: { "Cache-Control": OG_CACHE_CONTROL },
  });
}
