ALTER TABLE "tag_jobs" ADD COLUMN "resolve_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "tag_jobs_status_updated_idx" ON "tag_jobs" USING btree ("status","updated_at");