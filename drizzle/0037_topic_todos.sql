CREATE TABLE "topic_todos" (
	"topic_id" integer PRIMARY KEY NOT NULL,
	"items" text NOT NULL,
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE "topic_todos" ADD CONSTRAINT "topic_todos_topic_id_fkey" FOREIGN KEY ("topic_id") REFERENCES "public"."harness_topic"("id") ON DELETE cascade ON UPDATE no action;