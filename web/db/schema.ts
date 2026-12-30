import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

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

/** The most tags one person can follow. Also in the follow_counts CHECK constraint (changing it needs a migration). */
export const MAX_FOLLOWS = 100;

/**
 * How many tags each person follows: the same number as their `follows` rows,
 * kept in step by addFollow and removeFollow in the same statement as the row
 * change. The CHECK constraint is what enforces MAX_FOLLOWS under concurrent
 * follows: the increment runs on the row's latest committed version under a
 * row lock, so a follow past the limit fails as a whole.
 */
export const followCounts = pgTable(
  "follow_counts",
  {
    fid: bigint("fid", { mode: "number" }).primaryKey(),
    count: integer("count").notNull(),
  },
  (t) => [check("follow_counts_count_range", sql`${t.count} >= 0 AND ${t.count} <= ${sql.raw(String(MAX_FOLLOWS))}`)],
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

/**
 * Sign-in sessions for the mini app on Farcaster web (tagcaster-88r.52): one row per session token. The token itself
 * is never stored, only its SHA-256 (lib/auth/session.ts). Created only from a verified, recent Quick Auth token
 * (POST /api/session); expires a fixed 30 days after sign-in (`expires_at`, set and checked with the database's
 * clock); deleted with the person's data.
 */
export const sessions = pgTable(
  "sessions",
  {
    /** SHA-256 of the session token, lowercase hex. */
    tokenHash: text("token_hash").primaryKey(),
    fid: bigint("fid", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("sessions_fid_idx").on(t.fid), index("sessions_expires_at_idx").on(t.expiresAt)],
);

export type Follow = typeof follows.$inferSelect;
export type Event = typeof events.$inferSelect;
export type FollowCount = typeof followCounts.$inferSelect;
