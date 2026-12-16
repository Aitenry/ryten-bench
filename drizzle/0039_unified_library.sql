-- Unified multi-library schema and legacy backfill.
-- Legacy wiki/wiki_directories/directory_documents tables are intentionally retained for this
-- transition batch so existing sync appliers, graph tables and offline contracts keep working while
-- the unified library becomes the Notes UI's source of truth.

CREATE TABLE "libraries" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"summary" text,
	"sort_order" integer DEFAULT 0,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "library_folders" (
	"id" serial PRIMARY KEY NOT NULL,
	"library_id" integer NOT NULL,
	"parent_id" integer,
	"name" text NOT NULL,
	"summary" text,
	"tags" text,
	"image_id" text,
	"sort_order" integer DEFAULT 0,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now(),
	CONSTRAINT "library_folders_library_id_fkey" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "library_folders_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "public"."library_folders"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "library_folders_image_id_fkey" FOREIGN KEY ("image_id") REFERENCES "public"."images"("id") ON DELETE no action ON UPDATE no action
);
--> statement-breakpoint
CREATE TABLE "library_entries" (
	"id" serial PRIMARY KEY NOT NULL,
	"library_id" integer NOT NULL,
	"folder_id" integer,
	"document_id" integer,
	"todo_id" integer,
	"sort_order" integer DEFAULT 0,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now(),
	CONSTRAINT "library_entries_one_item_check" CHECK (((document_id IS NOT NULL)::int + (todo_id IS NOT NULL)::int) = 1),
	CONSTRAINT "library_entries_library_id_fkey" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "library_entries_folder_id_fkey" FOREIGN KEY ("folder_id") REFERENCES "public"."library_folders"("id") ON DELETE set null ON UPDATE no action,
	CONSTRAINT "library_entries_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "library_entries_todo_id_fkey" FOREIGN KEY ("todo_id") REFERENCES "public"."todo_items"("id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE INDEX "idx_libraries_sort_order" ON "libraries" USING btree ("sort_order" ASC NULLS LAST);
--> statement-breakpoint
CREATE INDEX "idx_library_folders_library_parent" ON "library_folders" USING btree ("library_id" ASC NULLS LAST,"parent_id" ASC NULLS LAST,"sort_order" ASC NULLS LAST);
--> statement-breakpoint
CREATE INDEX "idx_library_folders_parent_name" ON "library_folders" USING btree ("parent_id" ASC NULLS LAST,"name" ASC NULLS LAST);
--> statement-breakpoint
CREATE INDEX "idx_library_entries_library_folder" ON "library_entries" USING btree ("library_id" ASC NULLS LAST,"folder_id" ASC NULLS LAST);
--> statement-breakpoint
CREATE INDEX "idx_library_entries_folder" ON "library_entries" USING btree ("folder_id" ASC NULLS LAST);
--> statement-breakpoint
CREATE UNIQUE INDEX "uq_library_entries_document" ON "library_entries" USING btree ("document_id") WHERE "document_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "uq_library_entries_todo" ON "library_entries" USING btree ("todo_id") WHERE "todo_id" IS NOT NULL;
--> statement-breakpoint
-- Backfill: create one default library that owns all legacy notes content.
DO $$
DECLARE
	lib_id integer;
	folder_id integer;
	parent_new integer;
	wiki_row record;
	dir_row record;
	doc_link record;
	dir_map jsonb := '{}'::jsonb;
	wiki_map jsonb := '{}'::jsonb;
BEGIN
	IF EXISTS (SELECT 1 FROM libraries) THEN
		RETURN;
	END IF;

	INSERT INTO libraries (name, summary, sort_order)
	VALUES ('Library', NULL, 0)
	RETURNING id INTO lib_id;

	-- Each wiki becomes a top-level folder, preserving summary/tags/cover.
	FOR wiki_row IN SELECT * FROM wiki ORDER BY id LOOP
		INSERT INTO library_folders (library_id, parent_id, name, summary, tags, image_id, sort_order, created_at, updated_at)
		VALUES (
			lib_id,
			NULL,
			wiki_row.title,
			wiki_row.summary,
			wiki_row.tags,
			wiki_row.image_id,
			(SELECT count(*)::int FROM library_folders lf WHERE lf.library_id = lib_id AND lf.parent_id IS NULL),
			COALESCE(wiki_row.created_at, now()),
			COALESCE(wiki_row.updated_at, now())
		)
		RETURNING id INTO folder_id;
		wiki_map := jsonb_set(wiki_map, ARRAY['w:' || wiki_row.id::text], to_jsonb(folder_id));
	END LOOP;

	-- Wiki directories become child folders (parents ordered before children by level then id).
	FOR dir_row IN SELECT * FROM wiki_directories ORDER BY level NULLS FIRST, id LOOP
		parent_new := NULL;
		IF dir_row.parent_id IS NOT NULL AND dir_map ? ('d:' || dir_row.parent_id::text) THEN
			parent_new := (dir_map ->> ('d:' || dir_row.parent_id::text))::int;
		ELSIF wiki_map ? ('w:' || dir_row.wiki_id::text) THEN
			parent_new := (wiki_map ->> ('w:' || dir_row.wiki_id::text))::int;
		END IF;
		IF parent_new IS NULL THEN
			CONTINUE;
		END IF;
		INSERT INTO library_folders (library_id, parent_id, name, sort_order, created_at, updated_at)
		VALUES (
			lib_id,
			parent_new,
			dir_row.name,
			COALESCE(dir_row.sort_order, 0),
			COALESCE(dir_row.created_at, now()),
			COALESCE(dir_row.updated_at, now())
		)
		RETURNING id INTO folder_id;
		dir_map := jsonb_set(dir_map, ARRAY['d:' || dir_row.id::text], to_jsonb(folder_id));
	END LOOP;

	-- Linked documents: keep the primary link only (lowest directory sort_order then directory id).
	FOR doc_link IN
		SELECT DISTINCT ON (dd.doc_id)
			dd.doc_id,
			dd.directory_id,
			COALESCE(dd.sort_order, 0) AS link_order,
			dd.created_at AS link_created_at
		FROM directory_documents dd
		JOIN wiki_directories wd ON wd.id = dd.directory_id
		ORDER BY dd.doc_id, COALESCE(wd.sort_order, 0), wd.id, dd.id
	LOOP
		IF dir_map ? ('d:' || doc_link.directory_id::text) THEN
			folder_id := (dir_map ->> ('d:' || doc_link.directory_id::text))::int;
			INSERT INTO library_entries (library_id, folder_id, document_id, sort_order, created_at, updated_at)
			SELECT
				lib_id,
				folder_id,
				doc_link.doc_id,
				doc_link.link_order,
				COALESCE(doc_link.link_created_at, d.created_at, now()),
				COALESCE(d.updated_at, doc_link.link_created_at, now())
			FROM documents d
			WHERE d.id = doc_link.doc_id
			ON CONFLICT DO NOTHING;
		END IF;
	END LOOP;

	-- Standalone documents live at the library root.
	INSERT INTO library_entries (library_id, folder_id, document_id, sort_order, created_at, updated_at)
	SELECT
		lib_id,
		NULL,
		d.id,
		0,
		COALESCE(d.created_at, now()),
		COALESCE(d.updated_at, now())
	FROM documents d
	WHERE NOT EXISTS (SELECT 1 FROM library_entries le WHERE le.document_id = d.id);

	-- Todos live at the library root.
	INSERT INTO library_entries (library_id, folder_id, todo_id, sort_order, created_at, updated_at)
	SELECT
		lib_id,
		NULL,
		t.id,
		0,
		COALESCE(t.created_at, now()),
		COALESCE(t.updated_at, now())
	FROM todo_items t
	WHERE NOT EXISTS (SELECT 1 FROM library_entries le WHERE le.todo_id = t.id);
END $$;
