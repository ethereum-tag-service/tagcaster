import type { CastCardProps } from "@/components/cast-card/types";

export type Loaded<T> = { ok: true; value: T } | { ok: false };

export type FeedCard = { key: string; props: CastCardProps };
export type FeedView = { cards: FeedCard[]; nextCursor: string | null };
