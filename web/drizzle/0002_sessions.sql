CREATE TABLE "sessions" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"fid" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "sessions_fid_idx" ON "sessions" USING btree ("fid");--> statement-breakpoint
CREATE INDEX "sessions_expires_at_idx" ON "sessions" USING btree ("expires_at");