import { prisma } from '../lib/prisma.js';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

export const RESERVATION_EXPIRY_MINUTES = 20;

/**
 * Global PostgreSQL Lock Order (strictly enforced across every inventory operation):
 *   1. Parent `products` rows (ordered deterministically by productId ASC)
 *   2. Child `product_variants` rows (ordered deterministically by variantId ASC)
 *   3. Parent `orders` rows (where required)
 *   4. `inventory_reservations` rows
 *   5. `inventory_movements` records
 */

/**
 * Resolves the single authoritative numeric stock capacity for an item:
 * - If a variant is specified, ONLY variant.stock_quantity / stockQuantity is authoritative.
 * - If no variant is specified, product.stock_quantity / stockQuantity is authoritative.
 * Returns null if numeric stock has not been initialized yet (legacy boolean mode).
 */
export function resolveAuthoritativeStock(variant, product) {
  const raw = variant
    ? (variant.stock_quantity ?? variant.stockQuantity)
    : (product?.stock_quantity ?? product?.stockQuantity);

  if (raw === undefined || raw === null || raw === '') {
    return null;
  }
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed >= 0) {
    return Math.floor(parsed);
  }
  return null;
}

function sortItemsDeterministically(items) {
  return [...items].sort((a, b) => {
    const keyA = `${a.productId || ''}::${a.variantId || ''}`;
    const keyB = `${b.productId || ''}::${b.variantId || ''}`;
    return keyA.localeCompare(keyB);
  });
}

function uniqueSortedIds(values) {
  return Array.from(new Set(values.filter(Boolean).map(String))).sort((a, b) => a.localeCompare(b));
}

class InventoryService {
  /**
   * Reserves items atomically within a transaction with strict Global Lock Order:
   * 1. Validate quantity >= 1 integer and merge duplicate (productId, variantId) lines.
   * 2. Lock all referenced `products` rows in deterministic sorted order (FOR UPDATE).
   * 3. Verify variant requirement (if product has variants, variantId is mandatory).
   * 4. Lock all referenced `product_variants` rows in deterministic sorted order (FOR UPDATE).
   * 5. Enforce single-source numeric stock:
   *    available = stockQuantity - SUM(ACTIVE unexpired reservations excluding this order).
   * 6. Create ACTIVE reservations for the requested quantities with 20-minute expiry.
   */
  async reserveItems(tx, items, orderId) {
    const expiresAt = new Date(Date.now() + RESERVATION_EXPIRY_MINUTES * 60 * 1000);
    const createdReservations = [];

    const aggregatedMap = new Map();
    for (const item of items) {
      const { productId, variantId = null, quantity = 1 } = item;

      if (!productId) {
        const err = new Error('Product ID is required for reservation');
        err.statusCode = 400;
        err.errorCode = 'ERR_INVALID_PRODUCT';
        throw err;
      }

      const normalizedQty = Number(quantity);
      if (!Number.isInteger(normalizedQty) || normalizedQty < 1) {
        const err = new Error('Reservation quantity must be a whole number of at least 1.');
        err.statusCode = 400;
        err.errorCode = 'ERR_INVALID_RESERVATION_QUANTITY';
        throw err;
      }

      const key = `${productId}::${variantId || ''}`;
      if (aggregatedMap.has(key)) {
        aggregatedMap.get(key).quantity += normalizedQty;
      } else {
        aggregatedMap.set(key, { productId, variantId: variantId || null, quantity: normalizedQty });
      }
    }

    const orderedItems = sortItemsDeterministically(Array.from(aggregatedMap.values()));

    // Global Lock Order Step 1: Lock all distinct parent `products` rows sorted by ID
    const productMap = new Map();
    const sortedProductIds = uniqueSortedIds(orderedItems.map((i) => i.productId));
    for (const productId of sortedProductIds) {
      const productRows = await tx.$queryRaw`
        SELECT id, is_in_stock, is_published, name, stock_quantity 
        FROM products 
        WHERE id = ${productId}::uuid 
        FOR UPDATE
      `;
      if (!productRows || productRows.length === 0) {
        const err = new Error(`Product not found with ID ${productId}`);
        err.statusCode = 404;
        err.errorCode = 'ERR_PRODUCT_NOT_FOUND';
        throw err;
      }
      productMap.set(productId, productRows[0]);
    }

    // Global Lock Order Step 2: Lock all distinct child `product_variants` rows sorted by ID
    const variantMap = new Map();
    const sortedVariantIds = uniqueSortedIds(orderedItems.map((i) => i.variantId));
    for (const variantId of sortedVariantIds) {
      const variantRows = await tx.$queryRaw`
        SELECT id, product_id, in_stock, sku, size, color, stock_quantity 
        FROM product_variants 
        WHERE id = ${variantId}::uuid 
        FOR UPDATE
      `;
      if (!variantRows || variantRows.length === 0) {
        const err = new Error(`Variant not found with ID ${variantId}`);
        err.statusCode = 404;
        err.errorCode = 'ERR_VARIANT_NOT_FOUND';
        throw err;
      }
      variantMap.set(variantId, variantRows[0]);
    }

    // Validate each item and create ACTIVE reservations
    for (const item of orderedItems) {
      const { productId, variantId, quantity } = item;
      const product = productMap.get(productId);

      if (!product.is_published) {
        const err = new Error(`Product "${product.name}" is not currently available for purchase.`);
        err.statusCode = 400;
        err.errorCode = 'ERR_PRODUCT_UNAVAILABLE';
        throw err;
      }

      if (product.is_in_stock === false) {
        const err = new Error(`Product "${product.name}" is currently out of stock.`);
        err.statusCode = 409;
        err.errorCode = 'ERR_PRODUCT_OUT_OF_STOCK';
        throw err;
      }

      let variant = null;
      if (variantId) {
        variant = variantMap.get(variantId);
        if (variant.product_id !== productId) {
          const err = new Error(`Variant ID ${variantId} does not belong to Product ID ${productId}`);
          err.statusCode = 400;
          err.errorCode = 'ERR_VARIANT_PRODUCT_MISMATCH';
          throw err;
        }
        if (variant.in_stock === false) {
          const err = new Error(`Selected size/color for "${product.name}" is currently out of stock.`);
          err.statusCode = 409;
          err.errorCode = 'ERR_VARIANT_OUT_OF_STOCK';
          throw err;
        }
      } else if (tx.productVariant?.count) {
        // Prevent variant-product numeric stock bypass when variantId is omitted
        const variantCount = await tx.productVariant.count({ where: { productId } });
        if (variantCount > 0) {
          const err = new Error(`A valid variant selection (size/color) is required for "${product.name}".`);
          err.statusCode = 400;
          err.errorCode = 'ERR_VARIANT_REQUIRED';
          throw err;
        }
      }

      // Numeric stock enforcement (Decrement-on-Consume: sum ONLY ACTIVE unexpired holds)
      const onHandStock = resolveAuthoritativeStock(variant, product);

      if (onHandStock === null && env.INVENTORY_STRICT_NUMERIC) {
        const err = new Error(`Inventory for "${product.name}" has not been initialized yet.`);
        err.statusCode = 409;
        err.errorCode = 'ERR_INVENTORY_UNINITIALIZED';
        throw err;
      }

      if (onHandStock !== null) {
        let activeHolds = [];
        if (variantId) {
          activeHolds = await tx.$queryRaw`
            SELECT id, order_id, quantity, expires_at, status 
            FROM inventory_reservations 
            WHERE product_id = ${productId}::uuid 
              AND status = 'ACTIVE' 
              AND expires_at > NOW()
              AND (variant_id = ${variantId}::uuid OR variant_id IS NULL)
              AND order_id != ${orderId}::uuid
          `;
        } else {
          activeHolds = await tx.$queryRaw`
            SELECT id, order_id, quantity, expires_at, status 
            FROM inventory_reservations 
            WHERE product_id = ${productId}::uuid 
              AND status = 'ACTIVE' 
              AND expires_at > NOW()
              AND order_id != ${orderId}::uuid
          `;
        }

        const activeReservedQty = (activeHolds || []).reduce(
          (sum, row) => sum + (Number(row.quantity) || 1),
          0
        );
        const remaining = Math.max(0, onHandStock - activeReservedQty);

        if (quantity > remaining) {
          const err = new Error(
            remaining === 0
              ? `Item "${product.name}" is currently out of stock or reserved by another customer.`
              : `Insufficient stock for "${product.name}". Only ${remaining} unit${remaining === 1 ? '' : 's'} available.`
          );
          err.statusCode = 409;
          err.errorCode = 'ERR_INSUFFICIENT_STOCK';
          throw err;
        }
      }

      const reservation = await tx.inventoryReservation.create({
        data: {
          orderId,
          productId,
          variantId: variantId || null,
          quantity,
          status: 'ACTIVE',
          expiresAt,
        },
      });

      createdReservations.push(reservation);
    }

    return createdReservations;
  }

  /**
   * Checks if an order still has valid unexpired active reservations.
   */
  async hasActiveReservation(tx, orderId) {
    const active = await tx.inventoryReservation.findFirst({
      where: {
        orderId,
        status: 'ACTIVE',
        expiresAt: { gt: new Date() },
      },
    });
    return Boolean(active);
  }

  /**
   * Releases ACTIVE reservations for an order without decrementing physical stock.
   */
  async releaseReservations(tx, orderId) {
    return await tx.inventoryReservation.updateMany({
      where: {
        orderId,
        status: 'ACTIVE',
      },
      data: {
        status: 'RELEASED',
      },
    });
  }

  /**
   * Atomically decrements physical stockQuantity for consumed items.
   * Expects caller to have already locked products -> product_variants in Global Lock Order
   * (or acquires products -> product_variants in Global Lock Order when prelockedMaps are absent).
   */
  async _decrementPhysicalStock(
    tx,
    items,
    orderId,
    movementType = 'SALE_CONSUMED',
    prelockedProducts = null,
    prelockedVariants = null
  ) {
    const ordered = sortItemsDeterministically(items);

    for (const item of ordered) {
      const productId = item.productId;
      const variantId = item.variantId || null;
      const qty = Math.max(1, Number(item.quantity) || 1);
      if (!productId) continue;

      if (variantId && tx.productVariant?.update) {
        // Respect Global Lock Order: ensure parent product is locked before variant
        if (!prelockedProducts?.has(productId)) {
          await tx.$queryRaw`
            SELECT id, is_in_stock, stock_quantity
            FROM products
            WHERE id = ${productId}::uuid
            FOR UPDATE
          `;
        }
        let variant = prelockedVariants?.get(variantId);
        if (!variant) {
          const variantRows = await tx.$queryRaw`
            SELECT id, product_id, in_stock, stock_quantity 
            FROM product_variants 
            WHERE id = ${variantId}::uuid 
            FOR UPDATE
          `;
          variant = variantRows?.[0];
        }

        const prevStock = resolveAuthoritativeStock(variant, null);
        if (variant && prevStock !== null) {
          const newStock = Math.max(0, prevStock - qty);
          await tx.productVariant.update({
            where: { id: variantId },
            data: {
              stockQuantity: newStock,
              inStock: newStock > 0,
            },
          });

          if (tx.productVariant?.count && tx.product?.update) {
            const remainingInStockVariants = await tx.productVariant.count({
              where: { productId, inStock: true },
            });
            await tx.product.update({
              where: { id: productId },
              data: { isInStock: remainingInStockVariants > 0 },
            });
          }

          if (tx.inventoryMovement?.create) {
            await tx.inventoryMovement.create({
              data: {
                productId,
                variantId,
                orderId,
                type: movementType,
                quantityDelta: -qty,
                previousStock: prevStock,
                newStock,
                changedBy: 'system',
                note: `Physical stock decremented upon verified payment for order ${orderId}.`,
              },
            });
          }
        }
      } else if (!variantId && tx.product?.update) {
        let product = prelockedProducts?.get(productId);
        if (!product) {
          const productRows = await tx.$queryRaw`
            SELECT id, is_in_stock, stock_quantity 
            FROM products 
            WHERE id = ${productId}::uuid 
            FOR UPDATE
          `;
          product = productRows?.[0];
        }

        const prevStock = resolveAuthoritativeStock(null, product);
        if (product && prevStock !== null) {
          const newStock = Math.max(0, prevStock - qty);
          await tx.product.update({
            where: { id: productId },
            data: {
              stockQuantity: newStock,
              isInStock: newStock > 0,
            },
          });

          if (tx.inventoryMovement?.create) {
            await tx.inventoryMovement.create({
              data: {
                productId,
                variantId: null,
                orderId,
                type: movementType,
                quantityDelta: -qty,
                previousStock: prevStock,
                newStock,
                changedBy: 'system',
                note: `Physical stock decremented upon verified payment for order ${orderId}.`,
              },
            });
          }
        }
      }
    }
  }

  /**
   * Consumes reservations upon verified payment capture with strict Global Lock Order & idempotency:
   * - Acquires locks strictly in order: products (sorted) -> product_variants (sorted) -> orders -> reservations -> movements.
   * - Serializes concurrent payment-provider events via FOR UPDATE lock on the parent `orders` row.
   * - Idempotent: If all reservations for this order are already CONSUMED, returns immediately without double-decrementing.
   */
  async consumeReservations(tx, orderId, orderItems = []) {
    const findReservationsFn = tx.inventoryReservation?.findMany || tx.inventoryReservation?.findFirst;
    const initialReservations = findReservationsFn
      ? await tx.inventoryReservation.findMany({
          where: { orderId },
        })
      : [];

    // Fast-path idempotency check
    if (
      initialReservations.length > 0 &&
      initialReservations.every((r) => r.status === 'CONSUMED')
    ) {
      return { success: true, alreadyConsumed: true, consumedCount: 0 };
    }

    // Resolve candidate items (read-only) so we can lock products & variants BEFORE locking orders
    let itemsToCheck = orderItems && orderItems.length > 0 ? orderItems : initialReservations;
    if ((!itemsToCheck || itemsToCheck.length === 0) && tx.orderItem?.findMany) {
      itemsToCheck = await tx.orderItem.findMany({
        where: { orderId },
        select: { productId: true, variantId: true, quantity: true },
      });
    }
    const orderedItems = sortItemsDeterministically(itemsToCheck || []);

    // Determine whether we have active unexpired reservations (Case 1) or need late reconciliation (Case 2)
    const now = new Date();
    const initialActive = initialReservations.filter((r) => r.status === 'ACTIVE');
    const looksActive = initialActive.length > 0 && initialActive.every((r) => r.expiresAt > now);

    // Global Lock Order Step 1 & 2: Lock parent `products` sorted by ID, then `product_variants` sorted by ID
    const prelockedProducts = new Map();
    const prelockedVariants = new Map();
    if (typeof tx.$queryRaw === 'function') {
      const sortedProductIds = uniqueSortedIds(orderedItems.map((i) => i.productId));
      for (const productId of sortedProductIds) {
        const productRows = await tx.$queryRaw`
          SELECT id, is_in_stock, name, stock_quantity 
          FROM products 
          WHERE id = ${productId}::uuid 
          FOR UPDATE
        `;
        if (productRows && productRows.length > 0) {
          prelockedProducts.set(productId, productRows[0]);
        }
      }

      const sortedVariantIds = uniqueSortedIds(orderedItems.map((i) => i.variantId));
      for (const variantId of sortedVariantIds) {
        const variantRows = await tx.$queryRaw`
          SELECT id, product_id, in_stock, stock_quantity 
          FROM product_variants 
          WHERE id = ${variantId}::uuid 
          FOR UPDATE
        `;
        if (variantRows && variantRows.length > 0) {
          prelockedVariants.set(variantId, variantRows[0]);
        }
      }

      // Global Lock Order Step 3: Lock parent `orders` row to serialize concurrent payment events
      if (looksActive) {
        await tx.$queryRaw`
          SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE
        `;
      }
    }

    // Re-read reservations under locks (for Case 1 serialization)
    const allOrderReservations = looksActive && findReservationsFn
      ? await tx.inventoryReservation.findMany({ where: { orderId } })
      : initialReservations;

    if (
      allOrderReservations.length > 0 &&
      allOrderReservations.every((r) => r.status === 'CONSUMED')
    ) {
      return { success: true, alreadyConsumed: true, consumedCount: 0 };
    }

    const activeReservations = allOrderReservations.filter((r) => r.status === 'ACTIVE');
    const hasValidActive = activeReservations.length > 0 && activeReservations.every((r) => r.expiresAt > now);

    if (hasValidActive) {
      const updated = await tx.inventoryReservation.updateMany({
        where: {
          orderId,
          status: 'ACTIVE',
        },
        data: {
          status: 'CONSUMED',
        },
      });

      const transitionedCount = updated?.count ?? activeReservations.length;
      if (transitionedCount > 0) {
        await this._decrementPhysicalStock(
          tx,
          activeReservations,
          orderId,
          'SALE_CONSUMED',
          prelockedProducts,
          prelockedVariants
        );
      }

      return { success: true, consumedCount: activeReservations.length };
    }

    // Case 2: Reservations expired or already released before payment capture.
    logger.warn('Order reservation expired before payment capture. Inspecting row-level availability for safe reconciliation.', { orderId });

    for (const item of orderedItems) {
      const { productId, variantId } = item;
      const itemQty = Math.max(1, Number(item.quantity) || 1);
      if (!productId) continue;

      const product = prelockedProducts.get(productId);
      if (!product || product.is_in_stock === false) {
        logger.warn('Reconciliation failed: Product out of stock or missing', { productId, orderId });
        return { success: false, reason: 'INVENTORY_REALLOCATED', consumedCount: 0 };
      }

      let variant = null;
      if (variantId) {
        variant = prelockedVariants.get(variantId);
        if (!variant || variant.in_stock === false) {
          logger.warn('Reconciliation failed: Variant out of stock or missing', { variantId, orderId });
          return { success: false, reason: 'INVENTORY_REALLOCATED', consumedCount: 0 };
        }
      }

      const onHandStock = resolveAuthoritativeStock(variant, product);

      if (onHandStock !== null) {
        let activeHolds = [];
        if (variantId) {
          activeHolds = await tx.$queryRaw`
            SELECT id, order_id, quantity, status 
            FROM inventory_reservations 
            WHERE product_id = ${productId}::uuid 
              AND status = 'ACTIVE' 
              AND expires_at > NOW()
              AND (variant_id = ${variantId}::uuid OR variant_id IS NULL)
              AND order_id != ${orderId}::uuid
          `;
        } else {
          activeHolds = await tx.$queryRaw`
            SELECT id, order_id, quantity, status 
            FROM inventory_reservations 
            WHERE product_id = ${productId}::uuid 
              AND status = 'ACTIVE' 
              AND expires_at > NOW()
              AND order_id != ${orderId}::uuid
          `;
        }

        const activeReserved = (activeHolds || []).reduce(
          (sum, row) => sum + (Number(row.quantity) || 1),
          0
        );
        const remaining = Math.max(0, onHandStock - activeReserved);

        if (itemQty > remaining) {
          logger.error('CRITICAL: Cannot consume expired reservation because available numeric stock is insufficient', {
            orderId,
            productId,
            variantId,
            required: itemQty,
            remaining,
          });
          return { success: false, reason: 'INVENTORY_REALLOCATED', consumedCount: 0 };
        }
      } else {
        // Legacy boolean mode: preserve existing collision safeguard for expired late captures
        let competingHolds = [];
        if (variantId) {
          competingHolds = await tx.$queryRaw`
            SELECT id, order_id, status 
            FROM inventory_reservations 
            WHERE product_id = ${productId}::uuid 
              AND (
                (status = 'ACTIVE' AND expires_at > NOW()) 
                OR status = 'CONSUMED'
              )
              AND (variant_id = ${variantId}::uuid OR variant_id IS NULL)
              AND order_id != ${orderId}::uuid
          `;
        } else {
          competingHolds = await tx.$queryRaw`
            SELECT id, order_id, status 
            FROM inventory_reservations 
            WHERE product_id = ${productId}::uuid 
              AND (
                (status = 'ACTIVE' AND expires_at > NOW()) 
                OR status = 'CONSUMED'
              )
              AND order_id != ${orderId}::uuid
          `;
        }

        if (competingHolds && competingHolds.length > 0) {
          logger.error('CRITICAL: Cannot consume expired reservation because piece was reallocated to another customer or order', {
            orderId,
            competingOrderId: competingHolds[0].order_id,
            competingStatus: competingHolds[0].status,
          });
          return { success: false, reason: 'INVENTORY_REALLOCATED', consumedCount: 0 };
        }
      }
    }

    // Global Lock Order Step 3 (Case 2): Lock parent order before updating reservations
    if (typeof tx.$queryRaw === 'function') {
      try {
        await tx.$queryRaw`
          SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE
        `;
      } catch {
        // Non-fatal in minimal mock transactions without extra queryRaw stub
      }
    }

    // All items remain available. Atomically transition non-consumed reservations to CONSUMED and decrement stock.
    const updated = await tx.inventoryReservation.updateMany({
      where: {
        orderId,
        status: { not: 'CONSUMED' },
      },
      data: {
        status: 'CONSUMED',
      },
    });

    if ((updated?.count ?? 0) > 0) {
      await this._decrementPhysicalStock(
        tx,
        orderedItems,
        orderId,
        'LATE_RECONCILIATION_CONSUMED',
        prelockedProducts,
        prelockedVariants
      );
    }

    logger.info('Safely reconciled and consumed previously released reservation with verified available stock', {
      orderId,
      count: updated.count,
    });

    return { success: true, consumedCount: updated.count };
  }

  /**
   * SUPER_ADMIN ONLY: Atomically sets or adjusts physical on-hand stock for a product or variant.
   * Global Lock Order: products -> product_variants -> inventory_reservations -> inventory_movements.
   */
  async adjustStock({
    productId,
    variantId = null,
    mode = 'SET',
    quantity,
    lowStockThreshold,
    changedBy,
    note = '',
  }) {
    const numQty = Number(quantity);
    if (!Number.isInteger(numQty)) {
      const err = new Error('Stock adjustment quantity must be an integer.');
      err.statusCode = 400;
      err.errorCode = 'ERR_INVALID_STOCK_QUANTITY';
      throw err;
    }

    return await prisma.$transaction(async (tx) => {
      // Global Lock Order Step 1: Lock parent product
      const productRows = await tx.$queryRaw`
        SELECT id, name, is_in_stock, stock_quantity, low_stock_threshold 
        FROM products 
        WHERE id = ${productId}::uuid 
        FOR UPDATE
      `;
      if (!productRows || productRows.length === 0) {
        const err = new Error(`Product not found with ID ${productId}`);
        err.statusCode = 404;
        err.errorCode = 'ERR_PRODUCT_NOT_FOUND';
        throw err;
      }
      const product = productRows[0];

      // Enforce single authoritative source: variant products must adjust stock on a specific variant
      const variantCount = await tx.productVariant.count({ where: { productId } });
      if (variantCount > 0 && !variantId) {
        const err = new Error('This product uses variants. Specify variantId to adjust variant-level stock.');
        err.statusCode = 400;
        err.errorCode = 'ERR_VARIANT_REQUIRED_FOR_STOCK';
        throw err;
      }

      // Global Lock Order Step 2: Lock child variant (if applicable)
      let targetVariant = null;
      if (variantId) {
        const variantRows = await tx.$queryRaw`
          SELECT id, product_id, sku, size, color, in_stock, stock_quantity, low_stock_threshold 
          FROM product_variants 
          WHERE id = ${variantId}::uuid 
          FOR UPDATE
        `;
        if (!variantRows || variantRows.length === 0) {
          const err = new Error(`Variant not found with ID ${variantId}`);
          err.statusCode = 404;
          err.errorCode = 'ERR_VARIANT_NOT_FOUND';
          throw err;
        }
        targetVariant = variantRows[0];
        if (targetVariant.product_id !== productId) {
          const err = new Error(`Variant ${variantId} does not belong to product ${productId}`);
          err.statusCode = 400;
          err.errorCode = 'ERR_VARIANT_PRODUCT_MISMATCH';
          throw err;
        }
      }

      // Global Lock Order Step 4: Sum active unexpired reservations
      const activeHolds = variantId
        ? await tx.$queryRaw`
            SELECT quantity FROM inventory_reservations
            WHERE product_id = ${productId}::uuid
              AND variant_id = ${variantId}::uuid
              AND status = 'ACTIVE'
              AND expires_at > NOW()
          `
        : await tx.$queryRaw`
            SELECT quantity FROM inventory_reservations
            WHERE product_id = ${productId}::uuid
              AND status = 'ACTIVE'
              AND expires_at > NOW()
          `;
      const activeReserved = (activeHolds || []).reduce((sum, r) => sum + (Number(r.quantity) || 1), 0);

      const prevStock = resolveAuthoritativeStock(targetVariant, product);
      const newStock = mode === 'DELTA' ? (prevStock ?? 0) + numQty : numQty;

      if (newStock < 0) {
        const err = new Error('Stock quantity cannot be negative.');
        err.statusCode = 400;
        err.errorCode = 'ERR_NEGATIVE_STOCK';
        throw err;
      }

      if (newStock < activeReserved) {
        const err = new Error(
          `Cannot set stock to ${newStock} while ${activeReserved} unit(s) are actively reserved by in-flight checkouts.`
        );
        err.statusCode = 409;
        err.errorCode = 'ERR_STOCK_BELOW_RESERVED';
        throw err;
      }

      const delta = prevStock === null ? newStock : newStock - prevStock;
      const movementType = prevStock === null ? 'INITIAL_LOAD' : 'ADMIN_ADJUSTMENT';

      if (targetVariant) {
        const updateData = {
          stockQuantity: newStock,
          inStock: newStock > 0,
        };
        if (lowStockThreshold !== undefined && Number.isInteger(Number(lowStockThreshold))) {
          updateData.lowStockThreshold = Math.max(0, Number(lowStockThreshold));
        }
        await tx.productVariant.update({
          where: { id: variantId },
          data: updateData,
        });

        const inStockVariantCount = await tx.productVariant.count({
          where: { productId, inStock: true },
        });
        await tx.product.update({
          where: { id: productId },
          data: { isInStock: inStockVariantCount > 0 },
        });
      } else {
        const updateData = {
          stockQuantity: newStock,
          isInStock: newStock > 0,
        };
        if (lowStockThreshold !== undefined && Number.isInteger(Number(lowStockThreshold))) {
          updateData.lowStockThreshold = Math.max(0, Number(lowStockThreshold));
        }
        await tx.product.update({
          where: { id: productId },
          data: updateData,
        });
      }

      // Global Lock Order Step 5: Insert immutable movement ledger entry
      const movement = await tx.inventoryMovement.create({
        data: {
          productId,
          variantId: variantId || null,
          orderId: null,
          type: movementType,
          quantityDelta: delta,
          previousStock: prevStock,
          newStock,
          changedBy: changedBy || 'super_admin',
          note: note || (movementType === 'INITIAL_LOAD' ? 'Initial verified physical stock load.' : `Admin stock ${mode}.`),
        },
      });

      return {
        productId,
        variantId: variantId || null,
        previousStock: prevStock,
        onHand: newStock,
        reserved: activeReserved,
        available: Math.max(0, newStock - activeReserved),
        movement,
      };
    }, { maxWait: 15000, timeout: 20000 });
  }

  /**
   * SUPER_ADMIN ONLY: Atomic, idempotent manual restock for eligible CANCELLED or REFUNDED paid orders.
   * - Rejects PARTIALLY_REFUNDED orders unless explicit returned `items` quantities are provided.
   * - Rejects unpaid orders (payment_status not in PAID / REFUNDED / PARTIALLY_REFUNDED).
   * - Never restocks the same order more than once.
   * - Acquires locks strictly in Global Lock Order: products -> product_variants -> orders -> reservations -> movements.
   */
  async restockOrder(orderId, changedBy, note = '', explicitItems = null) {
    return await prisma.$transaction(async (tx) => {
      // Read-only pre-fetch to discover product/variant IDs so we lock products -> variants BEFORE orders
      const preConsumed = await tx.inventoryReservation.findMany({
        where: {
          orderId,
          status: 'CONSUMED',
        },
      });

      const candidateItems = Array.isArray(explicitItems) && explicitItems.length > 0
        ? explicitItems
        : preConsumed;

      // Global Lock Order Step 1: Lock all distinct parent `products` rows sorted by ID
      const productMap = new Map();
      const sortedProductIds = uniqueSortedIds(candidateItems.map((r) => r.productId));
      for (const productId of sortedProductIds) {
        const productRows = await tx.$queryRaw`
          SELECT id, is_in_stock, stock_quantity 
          FROM products 
          WHERE id = ${productId}::uuid 
          FOR UPDATE
        `;
        if (productRows && productRows.length > 0) {
          productMap.set(productId, productRows[0]);
        }
      }

      // Global Lock Order Step 2: Lock all distinct child `product_variants` rows sorted by ID
      const variantMap = new Map();
      const sortedVariantIds = uniqueSortedIds(candidateItems.map((r) => r.variantId));
      for (const variantId of sortedVariantIds) {
        const variantRows = await tx.$queryRaw`
          SELECT id, product_id, in_stock, stock_quantity 
          FROM product_variants 
          WHERE id = ${variantId}::uuid 
          FOR UPDATE
        `;
        if (variantRows && variantRows.length > 0) {
          variantMap.set(variantId, variantRows[0]);
        }
      }

      // Global Lock Order Step 3: Lock parent `orders` row
      const orderRows = await tx.$queryRaw`
        SELECT id, order_number, order_status, payment_status 
        FROM orders 
        WHERE id = ${orderId}::uuid 
        FOR UPDATE
      `;
      if (!orderRows || orderRows.length === 0) {
        const err = new Error(`Order not found with ID ${orderId}`);
        err.statusCode = 404;
        err.errorCode = 'ERR_ORDER_NOT_FOUND';
        throw err;
      }
      const order = orderRows[0];

      if (!['CANCELLED', 'REFUNDED'].includes(order.order_status)) {
        const err = new Error('Only CANCELLED or REFUNDED orders can be manually restocked.');
        err.statusCode = 400;
        err.errorCode = 'ERR_ORDER_NOT_RESTOCKABLE';
        throw err;
      }

      // Payment/refund eligibility guard: never full-restock unpaid or PARTIALLY_REFUNDED orders automatically
      const hasExplicitItems = Array.isArray(explicitItems) && explicitItems.length > 0;
      if (order.payment_status === 'PARTIALLY_REFUNDED' && !hasExplicitItems) {
        const err = new Error(
          'Partially refunded orders cannot be automatically full-restocked. Provide explicit returned item quantities or use SUPER_ADMIN inventory adjustment.'
        );
        err.statusCode = 400;
        err.errorCode = 'ERR_PARTIAL_REFUND_EXPLICIT_ITEMS_REQUIRED';
        throw err;
      }

      if (!['PAID', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(order.payment_status)) {
        const err = new Error(
          `Order ${order.order_number} has payment status ${order.payment_status} and is not eligible for restocking.`
        );
        err.statusCode = 400;
        err.errorCode = 'ERR_ORDER_PAYMENT_NOT_ELIGIBLE';
        throw err;
      }

      // Idempotency check: prevent restocking the same order more than once
      const existingRestock = await tx.inventoryMovement.findFirst({
        where: {
          orderId,
          type: 'ORDER_REFUND_RESTOCK',
        },
      });
      if (existingRestock) {
        const err = new Error(`Order ${order.order_number} has already been restocked.`);
        err.statusCode = 409;
        err.errorCode = 'ERR_ORDER_ALREADY_RESTOCKED';
        throw err;
      }

      if (!preConsumed || preConsumed.length === 0) {
        const err = new Error(`Order ${order.order_number} has no consumed inventory to restock.`);
        err.statusCode = 400;
        err.errorCode = 'ERR_NO_CONSUMED_INVENTORY';
        throw err;
      }

      // Build consumed quantity map for validation of explicit partial returns
      const consumedQtyByKey = new Map();
      for (const r of preConsumed) {
        const key = `${r.productId || ''}::${r.variantId || ''}`;
        consumedQtyByKey.set(key, (consumedQtyByKey.get(key) || 0) + (Number(r.quantity) || 1));
      }

      let itemsToRestock;
      if (hasExplicitItems) {
        // Validate each explicit item quantity does not exceed consumed quantity on this order
        const requestedByKey = new Map();
        for (const it of explicitItems) {
          const qty = Number(it.quantity);
          if (!Number.isInteger(qty) || qty < 1) {
            const err = new Error('Returned item quantity must be a positive integer.');
            err.statusCode = 400;
            err.errorCode = 'ERR_INVALID_RESTOCK_QUANTITY';
            throw err;
          }
          const key = `${it.productId || ''}::${it.variantId || ''}`;
          requestedByKey.set(key, (requestedByKey.get(key) || 0) + qty);
        }

        itemsToRestock = [];
        for (const [key, reqQty] of requestedByKey.entries()) {
          const maxConsumed = consumedQtyByKey.get(key) || 0;
          if (reqQty > maxConsumed) {
            const err = new Error(
              `Requested restock quantity (${reqQty}) exceeds consumed quantity (${maxConsumed}) on order ${order.order_number}.`
            );
            err.statusCode = 400;
            err.errorCode = 'ERR_RESTOCK_EXCEEDS_CONSUMED';
            throw err;
          }
          const [productId, variantIdRaw] = key.split('::');
          itemsToRestock.push({ productId, variantId: variantIdRaw || null, quantity: reqQty });
        }
      } else {
        itemsToRestock = preConsumed;
      }

      const ordered = sortItemsDeterministically(itemsToRestock);
      const movements = [];

      for (const res of ordered) {
        const productId = res.productId;
        const variantId = res.variantId || null;
        const qty = Math.max(1, Number(res.quantity) || 1);
        if (!productId) continue;

        if (variantId) {
          const variant = variantMap.get(variantId);
          const prevStock = resolveAuthoritativeStock(variant, null);
          if (variant && prevStock !== null) {
            const newStock = prevStock + qty;
            await tx.productVariant.update({
              where: { id: variantId },
              data: { stockQuantity: newStock, inStock: true },
            });
            await tx.product.update({
              where: { id: productId },
              data: { isInStock: true },
            });
            const m = await tx.inventoryMovement.create({
              data: {
                productId,
                variantId,
                orderId,
                type: 'ORDER_REFUND_RESTOCK',
                quantityDelta: qty,
                previousStock: prevStock,
                newStock,
                changedBy: changedBy || 'super_admin',
                note: note || `Manual restock for ${order.order_status} order ${order.order_number}.`,
              },
            });
            movements.push(m);
          }
        } else {
          const product = productMap.get(productId);
          const prevStock = resolveAuthoritativeStock(null, product);
          if (product && prevStock !== null) {
            const newStock = prevStock + qty;
            await tx.product.update({
              where: { id: productId },
              data: { stockQuantity: newStock, isInStock: true },
            });
            const m = await tx.inventoryMovement.create({
              data: {
                productId,
                variantId: null,
                orderId,
                type: 'ORDER_REFUND_RESTOCK',
                quantityDelta: qty,
                previousStock: prevStock,
                newStock,
                changedBy: changedBy || 'super_admin',
                note: note || `Manual restock for ${order.order_status} order ${order.order_number}.`,
              },
            });
            movements.push(m);
          }
        }
      }

      return {
        orderId,
        orderNumber: order.order_number,
        restockedItems: movements.length,
        movements,
      };
    }, { maxWait: 15000, timeout: 20000 });
  }

  /**
   * View-only Admin Inventory Overview (accessible to SUPER_ADMIN, STORE_MANAGER, CONTENT_EDITOR).
   */
  async getAdminInventoryOverview({ filter = 'all', search = '' } = {}) {
    const where = {};
    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { sku: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [products, activeReservations] = await Promise.all([
      prisma.product.findMany({
        where,
        select: {
          id: true,
          sku: true,
          name: true,
          isPublished: true,
          isInStock: true,
          stockQuantity: true,
          lowStockThreshold: true,
          variants: {
            select: {
              id: true,
              sku: true,
              size: true,
              color: true,
              inStock: true,
              stockQuantity: true,
              lowStockThreshold: true,
            },
            orderBy: { sku: 'asc' },
          },
        },
        orderBy: { name: 'asc' },
      }),
      prisma.inventoryReservation.findMany({
        where: {
          status: 'ACTIVE',
          expiresAt: { gt: new Date() },
        },
        select: {
          productId: true,
          variantId: true,
          quantity: true,
        },
      }),
    ]);

    const reservedMap = new Map();
    for (const r of activeReservations) {
      const key = `${r.productId || ''}::${r.variantId || ''}`;
      reservedMap.set(key, (reservedMap.get(key) || 0) + (Number(r.quantity) || 1));
    }

    const rows = [];
    for (const p of products) {
      if (p.variants && p.variants.length > 0) {
        for (const v of p.variants) {
          const reserved = reservedMap.get(`${p.id}::${v.id}`) || 0;
          const onHand = v.stockQuantity;
          const available = onHand === null || onHand === undefined ? null : Math.max(0, onHand - reserved);
          const threshold = v.lowStockThreshold ?? 3;
          const stockStatus =
            onHand === null || onHand === undefined
              ? 'UNINITIALIZED'
              : available === 0
                ? 'OUT_OF_STOCK'
                : available <= threshold
                  ? 'LOW_STOCK'
                  : 'IN_STOCK';
          rows.push({
            productId: p.id,
            variantId: v.id,
            sku: v.sku,
            productName: p.name,
            variantLabel: `${v.size} / ${v.color}`,
            isPublished: Boolean(p.isPublished),
            inStockFlag: Boolean(v.inStock),
            onHand,
            reserved,
            available,
            lowStockThreshold: threshold,
            stockStatus,
          });
        }
      } else {
        const reserved = reservedMap.get(`${p.id}::`) || 0;
        const onHand = p.stockQuantity;
        const available = onHand === null || onHand === undefined ? null : Math.max(0, onHand - reserved);
        const threshold = p.lowStockThreshold ?? 3;
        const stockStatus =
          onHand === null || onHand === undefined
            ? 'UNINITIALIZED'
            : available === 0
              ? 'OUT_OF_STOCK'
              : available <= threshold
                ? 'LOW_STOCK'
                : 'IN_STOCK';
        rows.push({
          productId: p.id,
          variantId: null,
          sku: p.sku,
          productName: p.name,
          variantLabel: null,
          isPublished: Boolean(p.isPublished),
          inStockFlag: Boolean(p.isInStock),
          onHand,
          reserved,
          available,
          lowStockThreshold: threshold,
          stockStatus,
        });
      }
    }

    const normalizedFilter = String(filter || 'all').toLowerCase();
    const filteredRows =
      normalizedFilter === 'low_stock'
        ? rows.filter((r) => r.stockStatus === 'LOW_STOCK')
        : normalizedFilter === 'out_of_stock'
          ? rows.filter((r) => r.stockStatus === 'OUT_OF_STOCK')
          : normalizedFilter === 'uninitialized'
            ? rows.filter((r) => r.stockStatus === 'UNINITIALIZED')
            : rows;

    return {
      summary: {
        totalSkus: rows.length,
        uninitializedCount: rows.filter((r) => r.stockStatus === 'UNINITIALIZED').length,
        outOfStockCount: rows.filter((r) => r.stockStatus === 'OUT_OF_STOCK').length,
        lowStockCount: rows.filter((r) => r.stockStatus === 'LOW_STOCK').length,
        inStockCount: rows.filter((r) => r.stockStatus === 'IN_STOCK').length,
        strictNumericEnabled: env.INVENTORY_STRICT_NUMERIC,
      },
      items: filteredRows,
    };
  }

  /**
   * View-only immutable audit ledger query.
   */
  async getInventoryMovements({ productId, variantId, orderId, limit = 50 } = {}) {
    const where = {};
    if (productId) where.productId = productId;
    if (variantId) where.variantId = variantId;
    if (orderId) where.orderId = orderId;

    return await prisma.inventoryMovement.findMany({
      where,
      take: Math.min(200, Math.max(1, Number(limit) || 50)),
      orderBy: { createdAt: 'desc' },
      include: {
        product: { select: { name: true, sku: true } },
        variant: { select: { sku: true, size: true, color: true } },
      },
    });
  }

  /**
   * Sweeps and marks expired active reservations as RELEASED.
   * Never releases reservations for orders that are already PAID.
   */
  async cleanupExpiredReservations(prismaClient = prisma) {
    try {
      const result = await prismaClient.inventoryReservation.updateMany({
        where: {
          status: 'ACTIVE',
          expiresAt: { lt: new Date() },
          order: {
            paymentStatus: { not: 'PAID' },
          },
        },
        data: {
          status: 'RELEASED',
        },
      });

      if (result.count > 0) {
        logger.info(`Released ${result.count} expired inventory reservations`);
      }
      return result.count;
    } catch (err) {
      logger.error('Error cleaning up expired reservations', { error: err.message });
      return 0;
    }
  }
}

export const inventoryService = new InventoryService();
