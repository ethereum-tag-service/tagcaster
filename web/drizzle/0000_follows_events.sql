CREATE TABLE "events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"fid" bigint NOT NULL,
	"type" text NOT NULL,
	"tag" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reference" text
);
--> statement-breakpoint
CREATE TABLE "follows" (
	"fid" bigint NOT NULL,
	"machine_name" text NOT NULL,
	"display" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "follows_pkey" PRIMARY KEY("fid","machine_name")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "events_first_follow_fid_key" ON "events" USING btree ("fid") WHERE "events"."type" = 'first_follow';--> statement-breakpoint
CREATE INDEX "events_fid_idx" ON "events" USING btree ("fid");