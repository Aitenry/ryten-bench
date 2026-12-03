CREATE TABLE "data_deferred_entity" (
	"dataset" text NOT NULL,
	"sync_id" uuid NOT NULL,
	"payload" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "data_deferred_entity_dataset_sync_id_pk" PRIMARY KEY("dataset","sync_id")
);
