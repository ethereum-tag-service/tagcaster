import "server-only";

// Page data loaders. A SubgraphError becomes a visible error state, never a 500.
// invalid_input (bad cursor, tag name or address) becomes notFound().

import { notFound } from "next/navigation";
import { getCasts } from "@/lib/casts";
import type { CastResult } from "@/lib/casts/types";
import { etscanBase } from "@/lib/links";
import { PAGE_SIZE, SubgraphError, type FeedPage } from "@/lib/subgraph";
import { SITE_LINKS, type LinkScheme } from "./link-scheme";
import { castResultFor, recordToCard } from "./record-to-card";
import type { FeedCard, FeedView, Loaded } from "./types";

export type { FeedCard, FeedView, Loaded } from "./types";

/** Run one subgraph read. SubgraphError → { ok: false } (logged); invalid_input → notFound(). */
export async function loadSubgraph<T>(label: string, read: () => Promise<T>): Promise<Loaded<T>> {
  try {
    return { ok: true, value: await read() };
  } catch (error) {
    if (!(error instanceof SubgraphError)) throw error;
    if (error.code === "invalid_input") notFound();
    // Messages never carry the full SUBGRAPH_URL or the API key (see lib/subgraph/errors.ts).
    console.error(`[viewer] ${label}: subgraph ${error.code}: ${error.message}`);
    return { ok: false };
  }
}

/** Extra pages read to fill a page that deletions left short. */
export const MAX_REFILL_PAGES = 3;

/**
 * A feed page with its casts hydrated and deleted casts left out. Hydration failure leaves cards onchain-only.
 *
 * `read` is called with no argument for the page asked for. When deletions leave fewer than PAGE_SIZE cards,
 * it is called again with the next cursor, up to MAX_REFILL_PAGES times, and those cards are appended whole.
 * So a page holds up to 2 × PAGE_SIZE − 1 cards, and `nextCursor` is always the last page read's own cursor.
 *
 * `scheme` sets the cards' tag and tagger links (site pages by default; MINI_LINKS on mini app pages).
 */
export async function loadFeed(
  label: string,
  read: (refillCursor?: string) => Promise<FeedPage>,
  scheme: LinkScheme = SITE_LINKS,
): Promise<Loaded<FeedView>> {
  const first = await loadSubgraph(label, () => read());
  if (!first.ok) return first;
  const base = etscanBase();
  const cards: FeedCard[] = [];
  let hiddenDeleted = 0;

  const add = async (page: FeedPage) => {
    const hashes = page.records.flatMap((r) => (r.castHash ? [r.castHash] : []));
    let casts: ReadonlyMap<string, CastResult> = new Map();
    if (hashes.length > 0) {
      try {
        casts = await getCasts(hashes);
      } catch (error) {
        console.error(`[viewer] ${label}: cast hydration failed (${error instanceof Error ? error.name : "unknown"})`);
      }
    }
    // A cast Neynar reports as gone (deleted by its author) is left out of the feed. The record stays onchain.
    // A failed lookup is not a deletion: those cards stay, onchain-only.
    const shown = page.records.filter((r) => castResultFor(r, casts)?.status !== "not_found");
    for (const r of shown) cards.push({ key: r.id, props: recordToCard(r, casts, base, scheme) });
    hiddenDeleted += page.records.length - shown.length;
  };

  await add(first.value);
  let nextCursor = first.value.nextCursor;
  for (let extra = 0; extra < MAX_REFILL_PAGES && hiddenDeleted > 0 && cards.length < PAGE_SIZE && nextCursor; extra++) {
    const cursor = nextCursor;
    let page: FeedPage;
    try {
      page = await read(cursor);
    } catch (error) {
      // The page asked for loaded; a failed refill only leaves it short.
      if (!(error instanceof SubgraphError)) throw error;
      console.error(`[viewer] ${label}: refill failed: subgraph ${error.code}: ${error.message}`);
      break;
    }
    await add(page);
    nextCursor = page.nextCursor;
  }
  return { ok: true, value: { cards, nextCursor, hiddenDeleted } };
}
