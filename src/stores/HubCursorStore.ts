/**
 * Hub cursor: the last Farcaster hub event id whose cast was handled
 * (enqueued, or skipped as not a tagging cast). The listener resubscribes
 * with fromId after a restart; tag_jobs dedupes the overlap by cast hash.
 */

import { eq, sql } from "drizzle-orm";
import { getDb } from "../db/index.js";
import { hubCursor } from "../db/schema.js";

export const DEFAULT_HUB_CURSOR = "farcaster-hub";

export interface HubCursorStore {
  load(): Promise<number | undefined>;
  save(eventId: number): Promise<void>;
}

export class PostgresHubCursorStore implements HubCursorStore {
  constructor(private readonly name = DEFAULT_HUB_CURSOR) {}

  async load(): Promise<number | undefined> {
    const [row] = await getDb().select().from(hubCursor).where(eq(hubCursor.name, this.name)).limit(1);
    return row?.eventId;
  }

  async save(eventId: number): Promise<void> {
    // GREATEST: a late write never moves the cursor backwards.
    await getDb()
      .insert(hubCursor)
      .values({ name: this.name, eventId })
      .onConflictDoUpdate({
        target: hubCursor.name,
        set: { eventId: sql`GREATEST(${hubCursor.eventId}, ${eventId})`, updatedAt: new Date() },
      });
  }
}
