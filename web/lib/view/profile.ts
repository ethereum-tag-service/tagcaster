import type { CastAuthor } from "@/components/cast-card/types";
import type { FeedCard } from "./types";

/** The author of the first found cast on the page, or null when none was found. */
export function profileFromCards(cards: readonly FeedCard[]): CastAuthor | null {
  for (const { props } of cards) {
    if (props.cast.state === "found") return props.cast.author;
  }
  return null;
}
