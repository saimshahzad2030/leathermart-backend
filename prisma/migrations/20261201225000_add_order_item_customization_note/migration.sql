-- Additive Migration: Optional Per-Item Customization Note on order_items
-- Safe for zero-downtime rollout. Existing order_items remain customization_note = NULL.
--
-- Rollback considerations:
--   ALTER TABLE "order_items" DROP COLUMN IF EXISTS "customization_note";
--   WARNING: Dropping this column after orders have persisted customer customization notes
--   will permanently delete those notes. Export/back up any non-null values before rolling back.

ALTER TABLE "order_items"
  ADD COLUMN IF NOT EXISTS "customization_note" TEXT;
