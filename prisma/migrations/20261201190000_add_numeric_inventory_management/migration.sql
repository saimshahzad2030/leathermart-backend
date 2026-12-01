-- Additive Migration: Numeric Inventory Management
-- Safe for zero-downtime rollout. Existing products and variants remain stock_quantity = NULL
-- until verified physical stock is entered by an authorized SUPER_ADMIN.

-- 1. Create InventoryMovementType enum
DO $$ BEGIN
  CREATE TYPE "InventoryMovementType" AS ENUM (
    'INITIAL_LOAD',
    'ADMIN_ADJUSTMENT',
    'SALE_CONSUMED',
    'ORDER_REFUND_RESTOCK',
    'LATE_RECONCILIATION_CONSUMED'
  );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- 2. Add nullable numeric stock columns and non-negative CHECK constraint to products
ALTER TABLE "products"
  ADD COLUMN IF NOT EXISTS "stock_quantity" INTEGER,
  ADD COLUMN IF NOT EXISTS "low_stock_threshold" INTEGER NOT NULL DEFAULT 3;

DO $$ BEGIN
  ALTER TABLE "products"
    ADD CONSTRAINT "products_stock_quantity_non_negative"
    CHECK ("stock_quantity" IS NULL OR "stock_quantity" >= 0);
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- 3. Add nullable numeric stock columns and non-negative CHECK constraint to product_variants
ALTER TABLE "product_variants"
  ADD COLUMN IF NOT EXISTS "stock_quantity" INTEGER,
  ADD COLUMN IF NOT EXISTS "low_stock_threshold" INTEGER NOT NULL DEFAULT 3;

DO $$ BEGIN
  ALTER TABLE "product_variants"
    ADD CONSTRAINT "product_variants_stock_quantity_non_negative"
    CHECK ("stock_quantity" IS NULL OR "stock_quantity" >= 0);
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- 4. Add composite index for fast active reservation sums
CREATE INDEX IF NOT EXISTS "inventory_reservations_product_id_variant_id_status_expires_a_idx"
  ON "inventory_reservations"("product_id", "variant_id", "status", "expires_at");

-- 5. Create immutable inventory_movements audit ledger table (ON DELETE RESTRICT protects history)
CREATE TABLE IF NOT EXISTS "inventory_movements" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "product_id" UUID NOT NULL,
  "variant_id" UUID,
  "order_id" UUID,
  "type" "InventoryMovementType" NOT NULL,
  "quantity_delta" INTEGER NOT NULL,
  "previous_stock" INTEGER,
  "new_stock" INTEGER NOT NULL,
  "changed_by" VARCHAR(150) NOT NULL,
  "note" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "inventory_movements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "inventory_movements_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "inventory_movements_variant_id_fkey"
    FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "inventory_movements_product_id_variant_id_created_at_idx"
  ON "inventory_movements"("product_id", "variant_id", "created_at");
CREATE INDEX IF NOT EXISTS "inventory_movements_order_id_idx"
  ON "inventory_movements"("order_id");
CREATE INDEX IF NOT EXISTS "inventory_movements_type_idx"
  ON "inventory_movements"("type");
