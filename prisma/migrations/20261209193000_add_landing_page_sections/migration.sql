-- Additive migration for Landing Page CMS (Phase 2B)
CREATE TABLE IF NOT EXISTS "landing_page_sections" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "section_key" VARCHAR(100) NOT NULL,
    "section_type" VARCHAR(60) NOT NULL,
    "title" VARCHAR(150) NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_visible" BOOLEAN NOT NULL DEFAULT true,
    "is_published" BOOLEAN NOT NULL DEFAULT false,
    "draft_content" JSONB NOT NULL DEFAULT '{}',
    "published_content" JSONB,
    "draft_translations_it" JSONB,
    "published_translations_it" JSONB,
    "draft_source_hash" VARCHAR(64),
    "it_source_hash" VARCHAR(64),
    "version" INTEGER NOT NULL DEFAULT 1,
    "published_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "landing_page_sections_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "landing_page_sections_section_key_key" ON "landing_page_sections"("section_key");
CREATE INDEX IF NOT EXISTS "landing_page_sections_is_published_is_visible_sort_order_idx" ON "landing_page_sections"("is_published", "is_visible", "sort_order");
