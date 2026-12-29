// "Delete my data" in the mini app's About page (app/mini/DeleteMyData.tsx renders it). Client-safe.
//
// Nothing is deleted on its own: deleteMyData is called only from the confirm button, after a first click asked.

import type { ApiResult, MiniApiClient } from "./api-client";

export const DELETE_DATA_PATH = "/api/me/data";

/** The response of DELETE /api/me/data (lib/person/api.ts). */
export type DeletedCounts = { follows: number; events: number };

/** One DELETE of everything stored for the signed-in person. */
export function deleteMyData(client: MiniApiClient): Promise<ApiResult<{ deleted: DeletedCounts }>> {
  return client.request<{ deleted: DeletedCounts }>(DELETE_DATA_PATH, { method: "DELETE" });
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What the person reads once the deletion succeeded. */
export function deletedMessage(deleted: Partial<DeletedCounts> | null | undefined): string {
  const follows = Number.isSafeInteger(deleted?.follows) ? (deleted?.follows as number) : 0;
  const events = Number.isSafeInteger(deleted?.events) ? (deleted?.events as number) : 0;
  if (follows === 0 && events === 0) return "Done. Tagcaster had no data stored for your Farcaster account.";
  return `Done. Deleted ${plural(follows, "followed tag", "followed tags")} and ${plural(events, "usage event", "usage events")}. Tagcaster now stores nothing for your Farcaster account.`;
}
