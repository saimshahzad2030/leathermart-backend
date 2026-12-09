-- Additive migration for Product and Category Italian translations (Phase 3D)
ALTER TABLE "categories"
  ADD COLUMN IF NOT EXISTS "translations_it" JSONB,
  ADD COLUMN IF NOT EXISTS "it_source_hash" VARCHAR(64);

ALTER TABLE "products"
  ADD COLUMN IF NOT EXISTS "translations_it" JSONB,
  ADD COLUMN IF NOT EXISTS "it_source_hash" VARCHAR(64);
