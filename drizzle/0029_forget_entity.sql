CREATE TABLE "data_forgotten" (
	"dataset" text NOT NULL,
	"sync_id" uuid NOT NULL,
	"forgotten_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "data_forgotten_dataset_sync_id_pk" PRIMARY KEY("dataset","sync_id")
);
