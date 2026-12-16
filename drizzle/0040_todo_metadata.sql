-- To-do metadata: summary, tags and cover image; the legacy category column folds into tags.
ALTER TABLE "todo_items" ADD COLUMN "summary" text;
--> statement-breakpoint
ALTER TABLE "todo_items" ADD COLUMN "tags" text;
--> statement-breakpoint
ALTER TABLE "todo_items" ADD COLUMN "image_id" text;
--> statement-breakpoint
ALTER TABLE "todo_items" ADD CONSTRAINT "todo_items_image_id_fkey" FOREIGN KEY ("image_id") REFERENCES "public"."images"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
UPDATE "todo_items" SET "tags" = json_build_array("category")::text
WHERE "category" IS NOT NULL AND btrim("category") <> ''
  AND ("tags" IS NULL OR btrim("tags") = '');
--> statement-breakpoint
DROP INDEX IF EXISTS "idx_todo_category";
--> statement-breakpoint
ALTER TABLE "todo_items" DROP COLUMN "category";
