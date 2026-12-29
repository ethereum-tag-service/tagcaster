CREATE TABLE "follow_counts" (
	"fid" bigint PRIMARY KEY NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "follow_counts_count_range" CHECK ("follow_counts"."count" >= 0 AND "follow_counts"."count" <= 100)
);
--> statement-breakpoint
-- Hand-added: count the follows that already exist (none were expected: no
-- endpoint wrote follows before this migration).
INSERT INTO "follow_counts" ("fid", "count") SELECT "fid", count(*)::int FROM "follows" GROUP BY "fid";
