CREATE TABLE "hub_cursor" (
	"name" text PRIMARY KEY NOT NULL,
	"event_id" bigint NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "signed_requests" (
	"request_hash" text PRIMARY KEY NOT NULL,
	"client_request_id" text NOT NULL,
	"channel" text NOT NULL,
	"tagger" text NOT NULL,
	"job_ids" jsonb NOT NULL,
	"request" jsonb NOT NULL,
	"payload" jsonb NOT NULL,
	"signature" text NOT NULL,
	"deadline" bigint NOT NULL,
	"status" text DEFAULT 'SIGNED' NOT NULL,
	"penalize" boolean DEFAULT false NOT NULL,
	"tx_hash" text,
	"broadcast_count" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tag_jobs" ALTER COLUMN "tagger" DROP NOT NULL;--> statement-breakpoint
CREATE INDEX "signed_requests_status_created_idx" ON "signed_requests" USING btree ("status","created_at");