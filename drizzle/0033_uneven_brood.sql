CREATE TABLE "document_chunks" (
	"id" serial PRIMARY KEY NOT NULL,
	"doc_id" integer NOT NULL,
	"chunk_index" integer NOT NULL,
	"heading" text,
	"content" text NOT NULL,
	"content_hash" text NOT NULL,
	"token_count" integer DEFAULT 0,
	"embedding" real[],
	"embedding_model" text,
	"embedded_at" timestamp,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now(),
	CONSTRAINT "document_chunks_doc_index_key" UNIQUE("doc_id","chunk_index")
);
--> statement-breakpoint
CREATE TABLE "document_index_state" (
	"doc_id" integer PRIMARY KEY NOT NULL,
	"content_hash" text NOT NULL,
	"embedding_model" text,
	"embedding" real[],
	"dim" integer DEFAULT 0,
	"chunk_count" integer DEFAULT 0,
	"embedded_chunks" integer DEFAULT 0,
	"status" text DEFAULT 'pending' NOT NULL,
	"error" text,
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "embedding_cache" (
	"content_hash" text NOT NULL,
	"model_key" text NOT NULL,
	"dim" integer NOT NULL,
	"embedding" real[] NOT NULL,
	"created_at" timestamp DEFAULT now(),
	CONSTRAINT "embedding_cache_pkey" PRIMARY KEY("content_hash","model_key")
);
--> statement-breakpoint
ALTER TABLE "document_chunks" ADD CONSTRAINT "document_chunks_doc_id_fkey" FOREIGN KEY ("doc_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_index_state" ADD CONSTRAINT "document_index_state_doc_id_fkey" FOREIGN KEY ("doc_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_document_chunks_doc" ON "document_chunks" USING btree ("doc_id" int4_ops);--> statement-breakpoint
CREATE INDEX "idx_document_chunks_hash" ON "document_chunks" USING btree ("content_hash" text_ops);--> statement-breakpoint
CREATE INDEX "idx_document_chunks_model" ON "document_chunks" USING btree ("embedding_model" text_ops);--> statement-breakpoint
CREATE INDEX "idx_document_index_state_model" ON "document_index_state" USING btree ("embedding_model" text_ops);--> statement-breakpoint
CREATE INDEX "idx_embedding_cache_model" ON "embedding_cache" USING btree ("model_key" text_ops);