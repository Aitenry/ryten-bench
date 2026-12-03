CREATE TABLE "data_platform_meta" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plugin_state_sync" (
	"plugin_id" text PRIMARY KEY NOT NULL,
	"rev" bigint DEFAULT 0 NOT NULL,
	"data" text NOT NULL,
	"updated_at" text NOT NULL,
	"hlc" text DEFAULT '' NOT NULL,
	"mode" text,
	"applied_rev" bigint DEFAULT 0 NOT NULL,
	"origin" text DEFAULT 'local' NOT NULL
);
