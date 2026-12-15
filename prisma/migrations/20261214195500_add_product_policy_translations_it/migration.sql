-- Strictly additive migration for ProductPolicy automatic Italian translation support
ALTER TABLE "product_policies"
  ADD COLUMN IF NOT EXISTS "translations_it" JSONB,
  ADD COLUMN IF NOT EXISTS "it_source_hash" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "translation_status" VARCHAR(20) DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS "translation_error" TEXT;
