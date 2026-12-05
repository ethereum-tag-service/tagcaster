CREATE TABLE "tag_jobs" (
	"job_id" text PRIMARY KEY NOT NULL,
	"cast_hash" text NOT NULL,
	"fid" integer NOT NULL,
	"tagger" text NOT NULL,
	"target_uri" text NOT NULL,
	"record_type" text NOT NULL,
	"tags" jsonb NOT NULL,
	"tag_count" integer NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"batch_id" text,
	"tx_hash" text,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"last_error" text
);
--> statement-breakpoint
CREATE INDEX "tag_jobs_status_idx" ON "tag_jobs" USING btree ("status");--> statement-breakpoint
CREATE INDEX "tag_jobs_status_created_idx" ON "tag_jobs" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "tag_jobs_batch_id_idx" ON "tag_jobs" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "tag_jobs_tx_hash_idx" ON "tag_jobs" USING btree ("tx_hash");