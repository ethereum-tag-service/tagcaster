// "Delete my data" in the mini app's About page (app/mini/DeleteMyData.tsx renders it). Client-safe.
//
// Nothing is deleted on its own: deleteMyData is called only from the confirm button, after a first click asked.

import type { ApiResult, MiniApiClient } from "./api-client";

export const DELETE_DATA_PATH = "/api/me/data";

/** The response of DELETE /api/me/data (lib/person/api.ts). */
export type DeletedCounts = { follows: number; events: number };

/**
 * One DELETE of everything stored for the signed-in person, sign-in sessions included. A tap (the confirm button): may
 * ask for sign-in on web. `endsSessions`: the client makes no session from it and forgets the stored one once it
 * succeeded (lib/mini/api-client.ts).
 */
export function deleteMyData(client: MiniApiClient): Promise<ApiResult<{ deleted: DeletedCounts }>> {
  return client.request<{ deleted: DeletedCounts }>(DELETE_DATA_PATH, { method: "DELETE", tap: true, endsSessions: true });
}

export const DELETED_COPY = "Done. You follow no tags, and your data is deleted.";
export const NOTHING_DELETED_COPY = "Done. Tagcaster had no follow data for you.";

/**
 * What the person reads once the deletion succeeded. It never says Tagcaster stores nothing: the processor keeps
 * public cast data, which this does not touch.
 */
export function deletedMessage(deleted: Partial<DeletedCounts> | null | undefined): string {
  const follows = Number.isSafeInteger(deleted?.follows) ? (deleted?.follows as number) : 0;
  const events = Number.isSafeInteger(deleted?.events) ? (deleted?.events as number) : 0;
  return follows === 0 && events === 0 ? NOTHING_DELETED_COPY : DELETED_COPY;
}
