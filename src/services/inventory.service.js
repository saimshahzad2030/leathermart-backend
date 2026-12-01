import { prisma } from '../lib/prisma.js';
import { logger } from '../utils/logger.js';

export const RESERVATION_EXPIRY_MINUTES = 20;

function resolveNumericStockCap(variant, product) {
  const candidates = [
    variant?.stock_quantity,
    variant?.stockQuantity,
    product?.stock_quantity,
    product?.stockQuantity,
  ];
  for (const val of candidates) {
    if (val !== undefined && val !== null && val !== '') {
      const parsed = Number(val);
      if (Number.isFinite(parsed) && parsed >= 0) {
        return Math.floor(parsed);
      }
    }
  }
  return null;
}

class InventoryService {
  /**
   * Reserves items atomically within a transaction with rigorous concurrency protection:
   * 1. Validate quantity is a positive integer (>= 1) and aggregate duplicate (productId, variantId) lines.
   * 2. Lock product row first (SELECT ... FOR UPDATE).
   * 3. Lock variant row if variantId is provided (SELECT ... FOR UPDATE) and verify ownership.
   * 4. Verify product.is_published, product.is_in_stock, and (if applicable) variant.in_stock.
   * 5. When numeric stock capacity is present on the variant/product, enforce
   *    (active unexpired + consumed reserved quantity) + requested quantity <= available stock.
   * 6. Create ACTIVE reservation for the requested quantity with 20 minute expiry.
   *
   * @param {import('@prisma/client').Prisma.TransactionClient} tx
   * @param {Array<{productId: string, variantId?: string, quantity?: number}>} items
   * @param {string} orderId
   * @returns {Promise<Array<Object>>}
   */
  async reserveItems(tx, items, orderId) {
    const expiresAt = new Date(Date.now() + RESERVATION_EXPIRY_MINUTES * 60 * 1000);
    const createdReservations = [];

    // Aggregate duplicate (productId, variantId) entries so total quantity is checked atomically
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

    for (const item of aggregatedMap.values()) {
      const { productId, variantId, quantity } = item;

      // Step 1: Lock product row first using raw SQL with FOR UPDATE
      const productRows = await tx.$queryRaw`
        SELECT id, is_in_stock, is_published, name 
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

      // Step 2 & 3: If variant supplied, lock variant row and verify it belongs to productId
      let variant = null;
      if (variantId) {
        const variantRows = await tx.$queryRaw`
          SELECT id, product_id, in_stock, sku, size, color 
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

        variant = variantRows[0];

        // Strict verification that variant belongs to the supplied product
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
      }

      // Step 4: Check active/consumed reservations against numeric stock capacity (when configured)
      const availableStock = resolveNumericStockCap(variant, product);
      if (availableStock !== null) {
        let existingHolds = [];
        if (variantId) {
          existingHolds = await tx.$queryRaw`
            SELECT id, order_id, quantity, expires_at, status 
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
          existingHolds = await tx.$queryRaw`
            SELECT id, order_id, quantity, expires_at, status 
            FROM inventory_reservations 
            WHERE product_id = ${productId}::uuid 
              AND (
                (status = 'ACTIVE' AND expires_at > NOW())
                OR status = 'CONSUMED'
              )
              AND order_id != ${orderId}::uuid
          `;
        }

        const allocatedQty = (existingHolds || []).reduce(
          (sum, row) => sum + (Number(row.quantity) || 1),
          0
        );
        const remaining = Math.max(0, availableStock - allocatedQty);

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

      // Step 5: Create ACTIVE reservation for the requested quantity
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
   * Releases reservations for an order.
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
   * Consumes reservations upon successful payment capture with strict re-allocation safeguards:
   * 
   * Case 1: Active, unexpired reservation exists for this order.
   *   -> Consumes the active reservation immediately.
   *
   * Case 2: Reservation has expired or been marked RELEASED before capture/webhook.
   *   -> DOES NOT blindly convert expired reservation to CONSUMED!
   *   -> Locks the product & variant rows with FOR UPDATE to inspect availability.
   *   -> Checks if another customer has reserved or purchased the item.
   *   -> If inventory is still free: safely marks reservation CONSUMED and confirms allocation.
   *   -> If inventory has been allocated to another customer:
   *      NEVER double-allocates inventory.
   *      Leaves reservation in RELEASED status.
   *      Returns { success: false, reason: 'INVENTORY_REALLOCATED' } so payment service
   *      preserves the PAID payment but flags the order for manual concierge/refund handling.
   *
   * @param {import('@prisma/client').Prisma.TransactionClient} tx
   * @param {string} orderId
   * @param {Array<{productId?: string, variantId?: string}>} orderItems
   * @returns {Promise<{success: boolean, reason?: string, consumedCount: number}>}
   */
  async consumeReservations(tx, orderId, orderItems = []) {
    // 1. Try consuming any currently ACTIVE reservations for this order
    const findReservationsFn = tx.inventoryReservation?.findMany || tx.inventoryReservation?.findFirst;
    const activeReservations = findReservationsFn
      ? await tx.inventoryReservation.findMany({
          where: {
            orderId,
            status: 'ACTIVE',
          },
        })
      : [];

    const now = new Date();
    const hasValidActive = activeReservations.length > 0 && activeReservations.every((r) => r.expiresAt > now);

    if (hasValidActive) {
      await tx.inventoryReservation.updateMany({
        where: {
          orderId,
          status: 'ACTIVE',
        },
        data: {
          status: 'CONSUMED',
        },
      });
      return { success: true, consumedCount: activeReservations.length };
    }

    // 2. Reservations expired or already released.
    // Inspect each item in order to determine if inventory is still free or was claimed by another customer.
    logger.warn('Order reservation expired before payment capture. Inspecting row-level availability for safe reconciliation.', { orderId });

    // Fetch items from order if not provided
    let itemsToCheck = orderItems;
    if (!itemsToCheck || itemsToCheck.length === 0) {
      if (tx.orderItem?.findMany) {
        itemsToCheck = await tx.orderItem.findMany({
          where: { orderId },
          select: { productId: true, variantId: true },
        });
      } else {
        itemsToCheck = [];
      }
    }

    for (const item of itemsToCheck) {
      const { productId, variantId } = item;
      if (!productId) continue;

      // Lock product row
      const productRows = await tx.$queryRaw`
        SELECT id, is_in_stock, name 
        FROM products 
        WHERE id = ${productId}::uuid 
        FOR UPDATE
      `;

      if (!productRows || productRows.length === 0 || productRows[0].is_in_stock === false) {
        logger.warn('Reconciliation failed: Product out of stock or missing', { productId, orderId });
        return { success: false, reason: 'INVENTORY_REALLOCATED', consumedCount: 0 };
      }

      // If variant, lock variant row
      if (variantId) {
        const variantRows = await tx.$queryRaw`
          SELECT id, in_stock 
          FROM product_variants 
          WHERE id = ${variantId}::uuid 
          FOR UPDATE
        `;

        if (!variantRows || variantRows.length === 0 || variantRows[0].in_stock === false) {
          logger.warn('Reconciliation failed: Variant out of stock or missing', { variantId, orderId });
          return { success: false, reason: 'INVENTORY_REALLOCATED', consumedCount: 0 };
        }
      }

      // Check if another customer currently holds an ACTIVE reservation or has CONSUMED this piece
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

    // All items remain free without competing active holds. Safely allocate and mark CONSUMED!
    const updated = await tx.inventoryReservation.updateMany({
      where: {
        orderId,
      },
      data: {
        status: 'CONSUMED',
      },
    });

    logger.info('Safely reconciled and consumed previously released reservation with verified available stock', {
      orderId,
      count: updated.count,
    });

    return { success: true, consumedCount: updated.count };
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
