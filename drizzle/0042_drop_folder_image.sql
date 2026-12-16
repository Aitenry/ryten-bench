ALTER TABLE "library_folders" DROP CONSTRAINT "library_folders_image_id_fkey";
--> statement-breakpoint
ALTER TABLE "library_folders" DROP COLUMN "image_id";
