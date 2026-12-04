CREATE TABLE "graph_llm_cache" (
	"cache_key" text PRIMARY KEY NOT NULL,
	"model_key" text NOT NULL,
	"response" text NOT NULL,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX "idx_graph_llm_cache_model" ON "graph_llm_cache" USING btree ("model_key" text_ops);