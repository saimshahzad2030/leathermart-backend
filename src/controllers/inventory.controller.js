import crypto from 'crypto';
import { inventoryService } from '../services/inventory.service.js';
import { ApiResponse } from '../utils/apiResponse.js';
import { env } from '../config/env.js';

export const InventoryController = {
  /**
   * GET /api/v1/admin/inventory
   * View-only inventory overview (SUPER_ADMIN, STORE_MANAGER, CONTENT_EDITOR).
   */
  async getInventoryOverview(req, res, next) {
    try {
      const { filter, search } = req.query;
      const result = await inventoryService.getAdminInventoryOverview({ filter, search });
      return ApiResponse.success(res, {
        data: result,
        message: 'Inventory overview retrieved successfully.',
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/v1/admin/inventory/movements
   * View-only immutable audit ledger (SUPER_ADMIN, STORE_MANAGER, CONTENT_EDITOR).
   */
  async getInventoryMovements(req, res, next) {
    try {
      const { productId, variantId, orderId, limit } = req.query;
      const movements = await inventoryService.getInventoryMovements({
        productId,
        variantId,
        orderId,
        limit,
      });
      return ApiResponse.success(res, {
        data: movements,
        message: 'Inventory movements retrieved successfully.',
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * PATCH /api/v1/admin/inventory/adjust
   * SUPER_ADMIN ONLY: Atomically sets or adjusts physical on-hand stock.
   */
  async adjustStock(req, res, next) {
    try {
      const { productId, variantId, mode, quantity, lowStockThreshold, note } = req.body;
      const changedBy = req.user?.email || req.admin?.email || 'super_admin';

      const result = await inventoryService.adjustStock({
        productId,
        variantId: variantId || null,
        mode,
        quantity,
        lowStockThreshold,
        changedBy,
        note,
      });

      return ApiResponse.success(res, {
        data: result,
        message: 'Inventory stock updated successfully.',
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/v1/admin/orders/:id/restock
   * SUPER_ADMIN ONLY: Idempotent manual restock for CANCELLED or REFUNDED paid orders.
   */
  async restockOrder(req, res, next) {
    try {
      const { id } = req.params;
      const { note, items } = req.body || {};
      const changedBy = req.user?.email || req.admin?.email || 'super_admin';

      const result = await inventoryService.restockOrder(id, changedBy, note, items);

      return ApiResponse.success(res, {
        data: result,
        message: 'Order inventory restocked successfully.',
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET/POST /api/v1/internal/cron/cleanup-reservations
   * Protected by CRON_SECRET. Sweeps expired ACTIVE reservations to RELEASED.
   */
  async cleanupExpiredReservationsCron(req, res, next) {
    try {
      const expectedSecret = env.CRON_SECRET;
      const authHeader = req.headers.authorization || '';
      const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const providedSecret = bearerToken || req.headers['x-cron-secret'] || '';

      if (!expectedSecret || !providedSecret) {
        return ApiResponse.error(res, {
          message: 'Unauthorized cron invocation.',
          errorCode: 'ERR_UNAUTHORIZED_CRON',
          statusCode: 401,
        });
      }

      const expectedBuf = Buffer.from(expectedSecret);
      const providedBuf = Buffer.from(String(providedSecret));
      if (
        expectedBuf.length !== providedBuf.length ||
        !crypto.timingSafeEqual(expectedBuf, providedBuf)
      ) {
        return ApiResponse.error(res, {
          message: 'Unauthorized cron invocation.',
          errorCode: 'ERR_UNAUTHORIZED_CRON',
          statusCode: 401,
        });
      }

      const releasedCount = await inventoryService.cleanupExpiredReservations();
      return ApiResponse.success(res, {
        data: { releasedCount },
        message: `Expired reservation sweep completed (${releasedCount} released).`,
      });
    } catch (err) {
      next(err);
    }
  },
};
