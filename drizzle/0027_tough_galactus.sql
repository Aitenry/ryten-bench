CREATE TABLE "data_change" (
	"seq" bigserial PRIMARY KEY NOT NULL,
	"op_id" uuid NOT NULL,
	"dataset" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"op" text NOT NULL,
	"base_cursor" bigint DEFAULT 0 NOT NULL,
	"hlc" text NOT NULL,
	"payload" text NOT NULL,
	"payload_hash" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "data_change_op_id_key" UNIQUE("op_id")
);
--> statement-breakpoint
CREATE TABLE "data_entity_map" (
	"dataset" text NOT NULL,
	"local_id" text NOT NULL,
	"sync_id" uuid NOT NULL,
	"deleted_at" timestamp,
	CONSTRAINT "data_entity_map_dataset_local_id_pk" PRIMARY KEY("dataset","local_id"),
	CONSTRAINT "data_entity_map_sync_id_key" UNIQUE("dataset","sync_id")
);
--> statement-breakpoint
CREATE TABLE "data_sync_state" (
	"id" text PRIMARY KEY NOT NULL,
	"cursor" bigint DEFAULT 0 NOT NULL,
	"device_id" text NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "data_change_state_seq_idx" ON "data_change" USING btree ("state","seq");--> statement-breakpoint
CREATE INDEX "data_change_entity_idx" ON "data_change" USING btree ("dataset","entity_id");