CREATE TABLE "graph_entity_index" (
	"entity_id" integer PRIMARY KEY NOT NULL,
	"embedding_model" text NOT NULL,
	"embedding" real[] NOT NULL,
	"dim" integer DEFAULT 0,
	"text_hash" text NOT NULL,
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE "graph_entity_index" ADD CONSTRAINT "graph_entity_index_entity_id_fkey" FOREIGN KEY ("entity_id") REFERENCES "public"."graph_entities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_graph_entity_index_model" ON "graph_entity_index" USING btree ("embedding_model" text_ops);