import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { env } from '../src/config/env.js';
import { inventoryService, resolveAuthoritativeStock } from '../src/services/inventory.service.js';
import { ProductService } from '../src/services/product.service.js';

describe('Numeric Inventory Management, Decrement-on-Consume & Strict RBAC Suite', () => {
  const prodId = '11111111-1111-4111-8111-111111111111';
  const varId = 'aaaaaaaa-1111-4111-8111-111111111111';
  const orderId = '99999999-1111-4111-8111-111111111111';

  const makeAdminToken = (role, email = `${role}@auraadorn.com`) =>
    jwt.sign({ id: `admin-${role}`, email, role }, env.JWT_SECRET, { expiresIn: '1h' });

  beforeEach(() => {
    vi.restoreAllMocks();
    env.INVENTORY_STRICT_NUMERIC = false;
  });

  afterEach(() => {
    env.INVENTORY_STRICT_NUMERIC = false;
  });

  it('1. enforces single authoritative stock source (variant stock for variant items, product stock for non-variant items)', () => {
    expect(resolveAuthoritativeStock({ stock_quantity: 4 }, { stock_quantity: 99 })).toBe(4);
    expect(resolveAuthoritativeStock({ stock_quantity: null }, { stock_quantity: 99 })).toBe(null);
    expect(resolveAuthoritativeStock(null, { stock_quantity: 12 })).toBe(12);
    expect(resolveAuthoritativeStock(null, { stock_quantity: null })).toBe(null);
  });

  it('2. decrements physical stock atomically on consumeReservations and prevents double-decrement on webhook retry', async () => {
    let variantStock = 5;
    let reservationStatus = 'ACTIVE';
    const movements = [];

    const mockTx = {
      inventoryReservation: {
        findMany: vi.fn().mockImplementation(async () => [
          {
            id: 'res-1',
            orderId,
            productId: prodId,
            variantId: varId,
            quantity: 2,
            status: reservationStatus,
            expiresAt: new Date(Date.now() + 600000),
          },
        ]),
        updateMany: vi.fn().mockImplementation(async ({ where, data }) => {
          if (reservationStatus === where.status) {
            reservationStatus = data.status;
            return { count: 1 };
          }
          return { count: 0 };
        }),
      },
      $queryRaw: vi.fn().mockImplementation(async () => [
        { id: varId, product_id: prodId, in_stock: true, stock_quantity: variantStock },
      ]),
      productVariant: {
        update: vi.fn().mockImplementation(async ({ data }) => {
          variantStock = data.stockQuantity;
          return { id: varId, ...data };
        }),
        count: vi.fn().mockResolvedValue(1),
      },
      product: {
        update: vi.fn().mockResolvedValue({ id: prodId, isInStock: true }),
      },
      inventoryMovement: {
        create: vi.fn().mockImplementation(async ({ data }) => {
          movements.push(data);
          return { id: 'mov-1', ...data };
        }),
      },
    };

    // First verified webhook delivery
    const first = await inventoryService.consumeReservations(mockTx, orderId);
    expect(first.success).toBe(true);
    expect(variantStock).toBe(3);
    expect(movements).toHaveLength(1);
    expect(movements[0]).toMatchObject({
      type: 'SALE_CONSUMED',
      quantityDelta: -2,
      previousStock: 5,
      newStock: 3,
    });

    // Duplicate webhook retry -> idempotent, NO second decrement
    const second = await inventoryService.consumeReservations(mockTx, orderId);
    expect(second.success).toBe(true);
    expect(second.alreadyConsumed).toBe(true);
    expect(variantStock).toBe(3);
    expect(movements).toHaveLength(1);
  });

  it('3. reconciles expired reservation when numeric stock remains available and decrements once', async () => {
    let variantStock = 5;
    const movements = [];

    const mockTx = {
      inventoryReservation: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'res-exp',
            orderId,
            productId: prodId,
            variantId: varId,
            quantity: 2,
            status: 'RELEASED',
            expiresAt: new Date(Date.now() - 60000),
          },
        ]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      $queryRaw: vi.fn()
        // Reconciliation check: product lock, variant lock, active holds (1 unit held by another order)
        .mockResolvedValueOnce([{ id: prodId, is_in_stock: true, name: 'Jacket', stock_quantity: null }])
        .mockResolvedValueOnce([{ id: varId, in_stock: true, stock_quantity: variantStock }])
        .mockResolvedValueOnce([{ id: 'other-res', order_id: 'other-order', quantity: 1, status: 'ACTIVE' }])
        // Decrement lock: variant lock
        .mockResolvedValueOnce([{ id: varId, product_id: prodId, in_stock: true, stock_quantity: variantStock }]),
      productVariant: {
        update: vi.fn().mockImplementation(async ({ data }) => {
          variantStock = data.stockQuantity;
          return { id: varId, ...data };
        }),
        count: vi.fn().mockResolvedValue(1),
      },
      product: { update: vi.fn().mockResolvedValue({}) },
      inventoryMovement: {
        create: vi.fn().mockImplementation(async ({ data }) => {
          movements.push(data);
          return { id: 'mov-late', ...data };
        }),
      },
    };

    const res = await inventoryService.consumeReservations(mockTx, orderId, [
      { productId: prodId, variantId: varId, quantity: 2 },
    ]);
    expect(res.success).toBe(true);
    expect(variantStock).toBe(3);
    expect(movements[0].type).toBe('LATE_RECONCILIATION_CONSUMED');
  });

  it('4. restockOrder is strictly idempotent and prevents restocking an order more than once', async () => {
    let variantStock = 3;
    const restockMovements = [];

    vi.spyOn(prisma, '$transaction').mockImplementation(async (cb) => {
      const tx = {
        $queryRaw: vi.fn()
          .mockResolvedValueOnce([{ id: prodId, is_in_stock: true, stock_quantity: null }])
          .mockResolvedValueOnce([{ id: varId, product_id: prodId, in_stock: true, stock_quantity: variantStock }])
          .mockResolvedValueOnce([{ id: orderId, order_number: 'AA-20261201-RSTK', order_status: 'CANCELLED', payment_status: 'PAID' }]),
        inventoryMovement: {
          findFirst: vi.fn().mockImplementation(async () => restockMovements[0] || null),
          create: vi.fn().mockImplementation(async ({ data }) => {
            restockMovements.push(data);
            return { id: 'mov-rstk-1', ...data };
          }),
        },
        inventoryReservation: {
          findMany: vi.fn().mockResolvedValue([
            { id: 'res-c', orderId, productId: prodId, variantId: varId, quantity: 2, status: 'CONSUMED' },
          ]),
        },
        productVariant: {
          update: vi.fn().mockImplementation(async ({ data }) => {
            variantStock = data.stockQuantity;
            return { id: varId, ...data };
          }),
        },
        product: { update: vi.fn().mockResolvedValue({}) },
      };
      return cb(tx);
    });

    const first = await inventoryService.restockOrder(orderId, 'super@auraadorn.com', 'Customer refund');
    expect(first.restockedItems).toBe(1);
    expect(variantStock).toBe(5);
    expect(restockMovements[0].type).toBe('ORDER_REFUND_RESTOCK');
    expect(restockMovements[0].quantityDelta).toBe(2);

    // Second attempt must be rejected
    await expect(
      inventoryService.restockOrder(orderId, 'super@auraadorn.com', 'Duplicate click')
    ).rejects.toMatchObject({
      errorCode: 'ERR_ORDER_ALREADY_RESTOCKED',
      statusCode: 409,
    });
    expect(variantStock).toBe(5);
  });

  it('5. enforces strict RBAC: STORE_MANAGER and CONTENT_EDITOR are view-only (403 on adjust and restock)', async () => {
    const managerToken = makeAdminToken('store_manager');
    const editorToken = makeAdminToken('content_editor');

    vi.spyOn(prisma.adminUser, 'findUnique').mockImplementation(async ({ where }) => {
      if (where.id === 'admin-store_manager') {
        return { id: 'admin-store_manager', email: 'manager@auraadorn.com', role: 'store_manager', isActive: true };
      }
      if (where.id === 'admin-content_editor') {
        return { id: 'admin-content_editor', email: 'editor@auraadorn.com', role: 'content_editor', isActive: true };
      }
      return null;
    });

    // View-only GET /admin/inventory is allowed for store_manager
    vi.spyOn(prisma.product, 'findMany').mockResolvedValue([]);
    vi.spyOn(prisma.inventoryReservation, 'findMany').mockResolvedValue([]);
    const viewRes = await request(app)
      .get('/api/v1/admin/inventory')
      .set('Authorization', `Bearer ${managerToken}`);
    expect(viewRes.status).toBe(200);

    // PATCH /admin/inventory/adjust MUST be 403 for store_manager and content_editor
    const adjManager = await request(app)
      .patch('/api/v1/admin/inventory/adjust')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ productId: prodId, mode: 'SET', quantity: 10 });
    expect(adjManager.status).toBe(403);

    const adjEditor = await request(app)
      .patch('/api/v1/admin/inventory/adjust')
      .set('Authorization', `Bearer ${editorToken}`)
      .send({ productId: prodId, mode: 'SET', quantity: 10 });
    expect(adjEditor.status).toBe(403);

    // POST /admin/orders/:id/restock MUST be 403 for store_manager and content_editor
    const restockManager = await request(app)
      .post(`/api/v1/admin/orders/${orderId}/restock`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ note: 'attempt' });
    expect(restockManager.status).toBe(403);

    const restockEditor = await request(app)
      .post(`/api/v1/admin/orders/${orderId}/restock`)
      .set('Authorization', `Bearer ${editorToken}`)
      .send({ note: 'attempt' });
    expect(restockEditor.status).toBe(403);
  });

  it('6. blocks destructive product deletion when historical order references exist', async () => {
    vi.spyOn(prisma.orderItem, 'count').mockResolvedValue(2);
    vi.spyOn(prisma.inventoryReservation, 'count').mockResolvedValue(0);
    vi.spyOn(prisma.inventoryMovement, 'count').mockResolvedValue(0);

    await expect(ProductService.deleteProduct(prodId)).rejects.toMatchObject({
      errorCode: 'ERR_PRODUCT_IN_USE',
      statusCode: 409,
    });
  });

  it('7. enforces INVENTORY_STRICT_NUMERIC=true on uninitialized NULL stock while keeping default false backward-compatible', async () => {
    env.INVENTORY_STRICT_NUMERIC = true;
    const mockTx = {
      $queryRaw: vi.fn()
        .mockResolvedValueOnce([{ id: prodId, is_in_stock: true, is_published: true, name: 'Jacket', stock_quantity: null }]),
      inventoryReservation: { create: vi.fn() },
    };

    await expect(
      inventoryService.reserveItems(mockTx, [{ productId: prodId, quantity: 1 }], orderId)
    ).rejects.toMatchObject({
      errorCode: 'ERR_INVENTORY_UNINITIALIZED',
      statusCode: 409,
    });
  });

  it('8. rejects unauthorized cron cleanup requests without valid CRON_SECRET', async () => {
    const res = await request(app).post('/api/v1/internal/cron/cleanup-reservations');
    expect(res.status).toBe(401);
  });

  it('9. rejects crafted request omitting variantId on a variant product (strict mode disabled AND enabled)', async () => {
    for (const strictFlag of [false, true]) {
      env.INVENTORY_STRICT_NUMERIC = strictFlag;
      const mockTx = {
        $queryRaw: vi.fn().mockResolvedValueOnce([
          { id: prodId, is_in_stock: true, is_published: true, name: 'Variant Jacket', stock_quantity: null },
        ]),
        productVariant: {
          count: vi.fn().mockResolvedValue(3),
        },
        inventoryReservation: { create: vi.fn() },
      };

      await expect(
        inventoryService.reserveItems(mockTx, [{ productId: prodId, quantity: 2 }], orderId)
      ).rejects.toMatchObject({
        errorCode: 'ERR_VARIANT_REQUIRED',
        statusCode: 400,
      });
      expect(mockTx.inventoryReservation.create).not.toHaveBeenCalled();
    }
  });

  it('10. rejects full-order restock on PARTIALLY_REFUNDED orders unless explicit returned items are supplied', async () => {
    vi.spyOn(prisma, '$transaction').mockImplementation(async (cb) => {
      const tx = {
        inventoryReservation: {
          findMany: vi.fn().mockResolvedValue([
            { id: 'res-c', orderId, productId: prodId, variantId: varId, quantity: 3, status: 'CONSUMED' },
          ]),
        },
        $queryRaw: vi.fn()
          .mockResolvedValueOnce([{ id: prodId, is_in_stock: true, stock_quantity: null }])
          .mockResolvedValueOnce([{ id: varId, product_id: prodId, in_stock: true, stock_quantity: 5 }])
          .mockResolvedValueOnce([{ id: orderId, order_number: 'AA-PARTIAL-1', order_status: 'REFUNDED', payment_status: 'PARTIALLY_REFUNDED' }]),
        inventoryMovement: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn() },
      };
      return cb(tx);
    });

    await expect(
      inventoryService.restockOrder(orderId, 'super@auraadorn.com', 'Partial refund')
    ).rejects.toMatchObject({
      errorCode: 'ERR_PARTIAL_REFUND_EXPLICIT_ITEMS_REQUIRED',
      statusCode: 400,
    });
  });

  it('11. blocks destructive product deletion when InventoryMovement audit history exists (even with zero orders)', async () => {
    vi.spyOn(prisma.orderItem, 'count').mockResolvedValue(0);
    vi.spyOn(prisma.inventoryReservation, 'count').mockResolvedValue(0);
    vi.spyOn(prisma.inventoryMovement, 'count').mockResolvedValue(1);

    await expect(ProductService.deleteProduct(prodId)).rejects.toMatchObject({
      errorCode: 'ERR_PRODUCT_IN_USE',
      statusCode: 409,
    });
  });
});
