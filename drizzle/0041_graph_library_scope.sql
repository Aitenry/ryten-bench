-- Graph scope cutover and legacy wiki retirement.
-- Graph rows are derived cache tied to a library (and optionally a folder-scope root). Legacy
-- wiki-scoped graph rows are remapped to the top-level folder created by 0039 from the same wiki;
-- unmatched derived rows are discarded. The legacy wiki tables are then dropped.

ALTER TABLE "graph_entities" ADD COLUMN "library_id" integer;
--> statement-breakpoint
ALTER TABLE "graph_entities" ADD COLUMN "folder_id" integer;
--> statement-breakpoint
ALTER TABLE "graph_relations" ADD COLUMN "library_id" integer;
--> statement-breakpoint
ALTER TABLE "graph_relations" ADD COLUMN "folder_id" integer;
--> statement-breakpoint
ALTER TABLE "graph_build_jobs" ADD COLUMN "library_id" integer;
--> statement-breakpoint
ALTER TABLE "graph_build_jobs" ADD COLUMN "folder_id" integer;
--> statement-breakpoint
CREATE TEMP TABLE "legacy_wiki_folder_map" AS
SELECT DISTINCT ON (w.id)
	w.id AS wiki_id,
	lf.id AS folder_id,
	lf.library_id AS library_id
FROM "wiki" w
JOIN "library_folders" lf
	ON lf.parent_id IS NULL
	AND lf.name = w.title
	AND COALESCE(lf.summary, '') = COALESCE(w.summary, '')
	AND COALESCE(lf.tags, '') = COALESCE(w.tags, '')
	AND COALESCE(lf.image_id, '') = COALESCE(w.image_id, '')
ORDER BY w.id, lf.sort_order NULLS LAST, lf.id;
--> statement-breakpoint
UPDATE "graph_entities" ge
SET "library_id" = m.library_id, "folder_id" = m.folder_id
FROM "legacy_wiki_folder_map" m
WHERE m.wiki_id = ge.wiki_id;
--> statement-breakpoint
UPDATE "graph_relations" gr
SET "library_id" = m.library_id, "folder_id" = m.folder_id
FROM "legacy_wiki_folder_map" m
WHERE m.wiki_id = gr.wiki_id;
--> statement-breakpoint
UPDATE "graph_build_jobs" gj
SET "library_id" = m.library_id, "folder_id" = m.folder_id
FROM "legacy_wiki_folder_map" m
WHERE m.wiki_id = gj.wiki_id;
--> statement-breakpoint
DELETE FROM "graph_entities" WHERE "library_id" IS NULL;
--> statement-breakpoint
DELETE FROM "graph_relations" WHERE "library_id" IS NULL;
--> statement-breakpoint
DELETE FROM "graph_build_jobs" WHERE "library_id" IS NULL;
--> statement-breakpoint
ALTER TABLE "graph_entities" ALTER COLUMN "library_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "graph_relations" ALTER COLUMN "library_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "graph_build_jobs" ALTER COLUMN "library_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "graph_entities" DROP CONSTRAINT "graph_entities_wiki_id_fkey";
--> statement-breakpoint
ALTER TABLE "graph_relations" DROP CONSTRAINT "graph_relations_wiki_id_fkey";
--> statement-breakpoint
ALTER TABLE "graph_build_jobs" DROP CONSTRAINT "graph_build_jobs_wiki_id_fkey";
--> statement-breakpoint
ALTER TABLE "graph_relations" DROP CONSTRAINT "uq_graph_relations_key";
--> statement-breakpoint
ALTER TABLE "graph_build_jobs" DROP CONSTRAINT "uq_graph_build_jobs_wiki";
--> statement-breakpoint
DROP INDEX "idx_graph_entities_wiki";
--> statement-breakpoint
DROP INDEX "idx_graph_relations_wiki";
--> statement-breakpoint
ALTER TABLE "graph_entities" DROP COLUMN "wiki_id";
--> statement-breakpoint
ALTER TABLE "graph_relations" DROP COLUMN "wiki_id";
--> statement-breakpoint
ALTER TABLE "graph_build_jobs" DROP COLUMN "wiki_id";
--> statement-breakpoint
ALTER TABLE "graph_entities" ADD CONSTRAINT "graph_entities_library_id_fkey" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "graph_entities" ADD CONSTRAINT "graph_entities_folder_id_fkey" FOREIGN KEY ("folder_id") REFERENCES "public"."library_folders"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "graph_relations" ADD CONSTRAINT "graph_relations_library_id_fkey" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "graph_relations" ADD CONSTRAINT "graph_relations_folder_id_fkey" FOREIGN KEY ("folder_id") REFERENCES "public"."library_folders"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "graph_build_jobs" ADD CONSTRAINT "graph_build_jobs_library_id_fkey" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "graph_build_jobs" ADD CONSTRAINT "graph_build_jobs_folder_id_fkey" FOREIGN KEY ("folder_id") REFERENCES "public"."library_folders"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "idx_graph_entities_scope" ON "graph_entities" USING btree ("library_id" ASC NULLS LAST,"folder_id" ASC NULLS LAST);
--> statement-breakpoint
CREATE INDEX "idx_graph_relations_scope" ON "graph_relations" USING btree ("library_id" ASC NULLS LAST,"folder_id" ASC NULLS LAST);
--> statement-breakpoint
CREATE INDEX "idx_graph_build_jobs_scope" ON "graph_build_jobs" USING btree ("library_id" ASC NULLS LAST,"folder_id" ASC NULLS LAST);
--> statement-breakpoint
ALTER TABLE "graph_relations" ADD CONSTRAINT "uq_graph_relations_key" UNIQUE ("library_id","source_id","target_id","relation_type");
--> statement-breakpoint
CREATE UNIQUE INDEX "uq_graph_build_jobs_library_root" ON "graph_build_jobs" USING btree ("library_id") WHERE "folder_id" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "uq_graph_build_jobs_library_folder" ON "graph_build_jobs" USING btree ("library_id","folder_id") WHERE "folder_id" IS NOT NULL;
--> statement-breakpoint
DROP TABLE "directory_documents";
--> statement-breakpoint
DROP TABLE "wiki_directories";
--> statement-breakpoint
DROP TABLE "wiki";
--> statement-breakpoint
DELETE FROM "data_entity_map" WHERE "dataset" IN ('notes.wikis', 'notes.document-links');
--> statement-breakpoint
DELETE FROM "data_forgotten" WHERE "dataset" IN ('notes.wikis', 'notes.document-links');
--> statement-breakpoint
DELETE FROM "data_change" WHERE "dataset" IN ('notes.wikis', 'notes.document-links');
