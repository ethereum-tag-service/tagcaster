import type { CastCardProps } from "@/components/cast-card/types";

export type Loaded<T> = { ok: true; value: T } | { ok: false };

export type FeedCard = { key: string; props: CastCardProps };
/** `hiddenDeleted`: records on this page left out because their cast was deleted on Farcaster. */
export type FeedView = { cards: FeedCard[]; nextCursor: string | null; hiddenDeleted?: number };
