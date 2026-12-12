ALTER TABLE "search_providers" DROP CONSTRAINT "search_providers_provider_check";--> statement-breakpoint
ALTER TABLE "search_settings" DROP CONSTRAINT "search_settings_default_provider_check";--> statement-breakpoint
ALTER TABLE "search_settings" ALTER COLUMN "default_provider" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "search_settings" ALTER COLUMN "default_provider" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "search_settings" DROP COLUMN "auto_fallback";--> statement-breakpoint
UPDATE "search_settings" SET "default_provider" = NULL WHERE "default_provider" = 'builtin';--> statement-breakpoint
DELETE FROM "search_providers" WHERE "provider" = 'builtin';--> statement-breakpoint
ALTER TABLE "search_providers" ADD CONSTRAINT "search_providers_provider_check" CHECK ("search_providers"."provider" in ('deepseek', 'tavily'));--> statement-breakpoint
ALTER TABLE "search_settings" ADD CONSTRAINT "search_settings_default_provider_check" CHECK ("search_settings"."default_provider" is null or "search_settings"."default_provider" in ('deepseek', 'tavily'));