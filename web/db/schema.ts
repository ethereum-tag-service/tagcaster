import { sql } from "drizzle-orm";
import { bigint, bigserial, index, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

// The website's own Postgres (Neon). Not the processor's database: that one
// lives on Fly with its own schema in ../drizzle/migrations.
//
// Migrations: web/drizzle/ (`corepack pnpm db:generate`, then
// `corepack pnpm db:migrate`; docs/RUNBOOK.md). Keep every change additive so
// a promoted deployment can roll back to the previous one on the same schema.

/** A person (Farcaster ID) following a tag. One row per pair. */
export const follows = pgTable(
  "follows",
  {
    fid: bigint("fid", { mode: "number" }).notNull(),
    /** The tag's machine name (lowercase, no #), the key ETS uses. */
    machineName: text("machine_name").notNull(),
    /** The tag as the person saw it, for display. */
    display: text("display").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "follows_pkey", columns: [t.fid, t.machineName] })],
);

/** Event types written to `events`. */
export const EVENT_FIRST_FOLLOW = "first_follow";

/**
 * Product events. `first_follow`: the first time a person follows any tag,
 * once per fid, with no tag, kept when they later unfollow; deleted with the
 * person's data.
 */
export const events = pgTable(
  "events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    fid: bigint("fid", { mode: "number" }).notNull(),
    type: text("type").notNull(),
    tag: text("tag"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    reference: text("reference"),
  },
  (t) => [
    uniqueIndex("events_first_follow_fid_key").on(t.fid).where(sql`${t.type} = 'first_follow'`),
    index("events_fid_idx").on(t.fid),
  ],
);

export type Follow = typeof follows.$inferSelect;
export type Event = typeof events.$inferSelect;
