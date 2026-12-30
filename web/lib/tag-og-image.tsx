import { ImageResponse } from "next/og";
import { after } from "next/server";
import type { ComponentProps, ReactElement } from "react";
import {
  OG_CACHE_CONTROL,
  OG_CACHE_CONTROL_DEGRADED,
  OG_MINIAPP_SIZE,
  OG_SIZE,
  SiteCard,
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
 * How long a card waits for the subgraph: one deadline for the tag lookup and the cast count together. The
 * subgraph client's own timeout is 10 s, and `getAllTags` reads every record on the channel (cached for 5
 * minutes, shared with the tag and tags pages), so a cold or stalled read could hold the card for seconds. Past
 * the deadline the card is drawn as in an outage: the URL's name, no chip, cached for a minute.
 */
export const SUBGRAPH_DEADLINE_MS = 1500;

const FAILED = Symbol("subgraph failed");
const TIMED_OUT = Symbol("timed out");

/**
 * Let a read that missed the deadline finish after the response, so its result reaches the subgraph cache and
 * the next card has it. Outside a request (tests) `after` throws; the read then simply runs on.
 */
function finishInBackground(read: Promise<unknown>): void {
  try {
    after(read.then(() => undefined));
  } catch {
    // Not in a request scope.
  }
}

/** `read`, or TIMED_OUT once `deadline` resolves first (then `read` finishes in the background). */
async function beforeDeadline<T>(read: Promise<T>, deadline: Promise<typeof TIMED_OUT>, what: string) {
  const result = await Promise.race([read, deadline]);
  if (result === TIMED_OUT) {
    console.error(`[viewer] tag card ${what}: no answer in ${SUBGRAPH_DEADLINE_MS} ms`);
    finishInBackground(read);
  }
  return result;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : "subgraph error");

/**
 * The tag (null when ETS has none) and its cast count on the channel (0 when it has no records), each FAILED when
 * its read errored or missed the shared deadline. Never throws.
 */
async function readTag(machineName: string): Promise<{ tag: TagInfo | null | typeof FAILED; count: number | typeof FAILED }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), SUBGRAPH_DEADLINE_MS);
  });
  const tagRead = getTag(machineName).catch((error: unknown): typeof FAILED => {
    console.error(`[viewer] tag card: ${errorText(error)}`);
    return FAILED;
  });
  const countRead = getAllTags().then(
    (all) => all.tags.find((t) => t.machineName === machineName)?.recordCount ?? 0,
    (error: unknown): typeof FAILED => {
      console.error(`[viewer] tag card count: ${errorText(error)}`);
      return FAILED;
    },
  );
  try {
    const [tag, count] = await Promise.all([
      beforeDeadline(tagRead, deadline, "tag"),
      beforeDeadline(countRead, deadline, "count"),
    ]);
    return { tag: tag === TIMED_OUT ? FAILED : tag, count: count === TIMED_OUT ? FAILED : count };
  } finally {
    clearTimeout(timer);
  }
}

export type TagCardProps = ComponentProps<typeof TagCard>;

/**
 * What a tag's image shows.
 * - `card`: the tag card. `degraded` when the subgraph failed (the tag lookup or the count errored or missed the
 *   deadline): it may lack the display version or the chip, and is cached briefly.
 * - `missing`: ETS has no such tag. The image is the site card, cached briefly (the tag may be minted soon), so
 *   no branded card carries arbitrary URL text.
 */
export type TagCardContent = { kind: "card"; props: TagCardProps; degraded: boolean } | { kind: "missing" };

/**
 * The tag as ETS shows it, laid out to fit; its cast count (chip from 10 casts); and a line: on the Farcaster
 * embed one of the taglines (`taglineFor`), on the link preview LINK_PREVIEW_LINE. When the subgraph fails, the
 * URL's name and no chip. Null for a name ETS would not accept.
 */
export async function tagCardContent(rawSegment: string, kind: TagCardKind): Promise<TagCardContent | null> {
  const raw = decodeSegment(rawSegment);
  let machineName: string;
  try {
    machineName = normalizeMachineName(raw);
  } catch {
    return null;
  }
  const [{ tag, count }, advance] = await Promise.all([readTag(machineName), displayAdvance()]);
  if (tag === null) return { kind: "missing" };
  const display = (tag === FAILED ? raw.trim() : tag.displayVersion).replace(/^#/, "");
  const chip = castCountLabel(count === FAILED ? null : count);
  const layout = layoutTag(display, tagCardBox(kind, chip !== null), advance);
  const line = kind === "miniapp" ? taglineFor(machineName, chip !== null) : LINK_PREVIEW_LINE;
  return { kind: "card", props: { kind, layout, chip, line }, degraded: tag === FAILED || count === FAILED };
}

/**
 * A tag's image (`tagCardContent`): the Farcaster embed (`miniapp`, 1200x800, 3:2) or the link preview (`link`,
 * 1200x630). The image never fails on a subgraph outage. A card drawn during one, and the site card for a tag ETS
 * does not have, are cached for a minute (OG_CACHE_CONTROL_DEGRADED); any other for a day. 404 for a name ETS
 * would not accept. The URL's query (the `?v=` cache version) is ignored. Used by `/tag/[name]/og` and
 * `/tag/[name]/og/miniapp`.
 */
export async function tagCardImage(rawSegment: string, kind: TagCardKind): Promise<Response> {
  const [content, fonts] = await Promise.all([tagCardContent(rawSegment, kind), ogFonts()]);
  if (!content) return new Response("Not found", { status: 404 });
  // Drawn before the response starts, so a failure can still be answered: next/og draws as the body streams, and
  // an error there (e.g. a fallback font with an OpenType table it cannot read, as for Arabic) would cut the
  // response off. On a failure the site card is drawn instead, cached briefly.
  const render = (element: ReactElement) =>
    new ImageResponse(element, { ...(kind === "miniapp" ? OG_MINIAPP_SIZE : OG_SIZE), fonts }).arrayBuffer();
  let fresh = content.kind === "card" && !content.degraded;
  let png: ArrayBuffer;
  try {
    png = await render(content.kind === "card" ? <TagCard {...content.props} /> : <SiteCard />);
  } catch (error) {
    console.error(`[viewer] tag card render: ${errorText(error)}`);
    fresh = false;
    png = await render(<SiteCard />);
  }
  return new Response(png, {
    headers: { "Content-Type": "image/png", "Cache-Control": fresh ? OG_CACHE_CONTROL : OG_CACHE_CONTROL_DEGRADED },
  });
}
