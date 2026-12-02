ALTER TABLE "data_sync_state" ADD COLUMN "device_seq" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "data_sync_state" ADD COLUMN "open_batch" jsonb;