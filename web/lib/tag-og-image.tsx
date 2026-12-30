import { ImageResponse } from "next/og";
import type { ComponentProps } from "react";
import {
  OG_CACHE_CONTROL,
  OG_MINIAPP_SIZE,
  OG_SIZE,
  TagCard,
  displayAdvance,
  ogFonts,
  tagCardBox,
  type TagCardKind,
} from "@/lib/og-card";
import { getAllTags, getTag, normalizeMachineName, type TagInfo } from "@/lib/subgraph";
import { castCountLabel, layoutTag, LINK_PREVIEW_LINE, taglineFor } from "@/lib/tag-card-layout";
import { decodeSegment } from "@/lib/view/params";

/**
 * How long the card waits for the tag's cast count. `getAllTags` reads every record on the channel (cached for
 * 5 minutes, shared with the tag and tags pages); a cold read can take seconds. Past this the card is drawn
 * without the chip.
 */
export const CAST_COUNT_TIMEOUT_MS = 1500;

/**
 * Records on the channel that carry the tag (the tag page's count), or null on any subgraph error or after
 * CAST_COUNT_TIMEOUT_MS. Never throws.
 */
async function castCount(machineName: string): Promise<number | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), CAST_COUNT_TIMEOUT_MS);
  });
  const read = getAllTags().then(
    (all) => all.tags.find((t) => t.machineName === machineName)?.recordCount ?? 0,
    (error: unknown) => {
      console.error(`[viewer] tag card count: ${error instanceof Error ? error.message : "subgraph error"}`);
      return null;
    },
  );
  try {
    const result = await Promise.race([read, timeout]);
    if (result === "timeout") {
      console.error(`[viewer] tag card count: no answer in ${CAST_COUNT_TIMEOUT_MS} ms`);
      return null;
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}

export type TagCardProps = ComponentProps<typeof TagCard>;

/**
 * What a tag's card shows: the tag as ETS shows it, laid out to fit; its cast count (chip from 10 casts); and a
 * line: on the Farcaster embed one of the taglines (`taglineFor`), on the link preview LINK_PREVIEW_LINE. When the
 * subgraph is not reachable, the URL's name and no chip. Null for a name ETS would not accept.
 */
export async function tagCardProps(rawSegment: string, kind: TagCardKind): Promise<TagCardProps | null> {
  const raw = decodeSegment(rawSegment);
  let machineName: string;
  try {
    machineName = normalizeMachineName(raw);
  } catch {
    return null;
  }
  const [info, count, advance] = await Promise.all([
    getTag(machineName).catch((error: unknown): TagInfo | null => {
      console.error(`[viewer] tag card: ${error instanceof Error ? error.message : "subgraph error"}`);
      return null;
    }),
    castCount(machineName),
    displayAdvance(),
  ]);
  const display = (info?.displayVersion ?? raw.trim()).replace(/^#/, "");
  const chip = castCountLabel(count);
  const layout = layoutTag(display, tagCardBox(kind, chip !== null), advance);
  const line = kind === "miniapp" ? taglineFor(machineName, chip !== null) : LINK_PREVIEW_LINE;
  return { kind, layout, chip, line };
}

/**
 * A tag's card image (`tagCardProps`): the Farcaster embed (`miniapp`, 1200x800, 3:2) or the link preview (`link`,
 * 1200x630). The image never fails on a subgraph outage. 404 for a name ETS would not accept.
 * Used by `/tag/[name]/og` and `/tag/[name]/og/miniapp`.
 */
export async function tagCardImage(rawSegment: string, kind: TagCardKind): Promise<Response> {
  const [props, fonts] = await Promise.all([tagCardProps(rawSegment, kind), ogFonts()]);
  if (!props) return new Response("Not found", { status: 404 });
  return new ImageResponse(<TagCard {...props} />, {
    ...(kind === "miniapp" ? OG_MINIAPP_SIZE : OG_SIZE),
    fonts,
    headers: { "Cache-Control": OG_CACHE_CONTROL },
  });
}
