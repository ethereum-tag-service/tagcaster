import "server-only";

// Page data loaders. A SubgraphError becomes a visible error state, never a 500.
// invalid_input (bad cursor, tag name or address) becomes notFound().

import { notFound } from "next/navigation";
import { getCasts } from "@/lib/casts";
import type { CastResult } from "@/lib/casts/types";
import { etscanBase } from "@/lib/links";
import { SubgraphError, type FeedPage } from "@/lib/subgraph";
import { castResultFor, recordToCard } from "./record-to-card";
import type { FeedView, Loaded } from "./types";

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

/** A feed page with its casts hydrated and deleted casts left out. Hydration failure leaves cards onchain-only. */
export async function loadFeed(label: string, read: () => Promise<FeedPage>): Promise<Loaded<FeedView>> {
  const page = await loadSubgraph(label, read);
  if (!page.ok) return page;
  const { records, nextCursor } = page.value;
  const hashes = records.flatMap((r) => (r.castHash ? [r.castHash] : []));
  let casts: ReadonlyMap<string, CastResult> = new Map();
  if (hashes.length > 0) {
    try {
      casts = await getCasts(hashes);
    } catch (error) {
      console.error(`[viewer] ${label}: cast hydration failed (${error instanceof Error ? error.name : "unknown"})`);
    }
  }
  const base = etscanBase();
  // A cast Neynar reports as gone (deleted by its author) is left out of the feed. The record stays onchain.
  // A failed lookup is not a deletion: those cards stay, onchain-only.
  const shown = records.filter((r) => castResultFor(r, casts)?.status !== "not_found");
  return {
    ok: true,
    value: {
      cards: shown.map((r) => ({ key: r.id, props: recordToCard(r, casts, base) })),
      nextCursor,
      hiddenDeleted: records.length - shown.length,
    },
  };
}
