import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { paypalService } from '../src/services/paypal.service.js';
import { inventoryService } from '../src/services/inventory.service.js';
import { orderService } from '../src/services/order.service.js';
import { paymentService } from '../src/services/payment.service.js';
import { ROLES } from '../src/config/constants.js';
import jwt from 'jsonwebtoken';
import { env } from '../src/config/env.js';

describe('Order & PayPal Sandbox Payment Security & Regression Suite', () => {
  const sampleProductId = '11111111-1111-1111-1111-111111111111';
  const sampleVariantId = '22222222-2222-2222-2222-222222222222';
  const sampleOrderId = '33333333-3333-3333-3333-333333333333';
  const validRawToken = 'secret-raw-guest-token-1234567890abcdef';
  const validTokenHash = orderService.hashToken(validRawToken);

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('1. Guest Order Authorization & Cross-Customer Protection', () => {
    it('should reject PayPal create-order when raw guest access token is missing or unauthorized', async () => {
      vi.spyOn(prisma.order, 'findUnique').mockResolvedValue({
        id: sampleOrderId,
        currency: 'EUR',
        totalAmount: 349,
        paymentStatus: 'PENDING',
        orderStatus: 'PENDING',
        accessTokenHash: validTokenHash,
      });

      await expect(
        paymentService.createPayPalOrder(sampleOrderId, 'invalid-attacker-token')
      ).rejects.toMatchObject({
        errorCode: 'ERR_FORBIDDEN_ORDER_ACCESS',
        statusCode: 403,
      });
    });

    it('should reject PayPal capture-order when raw guest access token does not match target order hash', async () => {
      vi.spyOn(prisma.payment, 'findFirst').mockResolvedValue({
        id: 'pay-1',
        provider: 'PAYPAL',
        providerOrderId: 'PAYPAL-ORD-111',
        paymentStatus: 'PENDING',
        order: {
          id: sampleOrderId,
          totalAmount: 349,
          currency: 'EUR',
          accessTokenHash: validTokenHash,
        },
      });

      await expect(
        paymentService.capturePayPalOrder('PAYPAL-ORD-111', 'wrong-guest-token')
      ).rejects.toMatchObject({
        errorCode: 'ERR_FORBIDDEN_CAPTURE_ACCESS',
        statusCode: 403,
      });
    });

    it('should reject payment session initiation if inventory reservation has expired', async () => {
      vi.spyOn(prisma.order, 'findUnique').mockResolvedValue({
        id: sampleOrderId,
        currency: 'EUR',
        totalAmount: 349,
        paymentStatus: 'PENDING',
        orderStatus: 'PENDING',
        accessTokenHash: validTokenHash,
      });

      vi.spyOn(inventoryService, 'hasActiveReservation').mockResolvedValue(false);

      await expect(
        paymentService.createPayPalOrder(sampleOrderId, validRawToken)
      ).rejects.toMatchObject({
        errorCode: 'ERR_RESERVATION_EXPIRED',
        statusCode: 409,
      });
    });
  });

  describe('2. PayPal Capture Validation (Amounts, Currency & Cross-Order IDs)', () => {
    it('should reject capture when captured amount does not match internal order total', async () => {
      vi.spyOn(prisma.payment, 'findFirst').mockResolvedValue({
        id: 'pay-1',
        provider: 'PAYPAL',
        providerOrderId: 'PAYPAL-ORD-111',
        paymentStatus: 'PENDING',
        order: {
          id: sampleOrderId,
          totalAmount: 349.00,
          currency: 'EUR',
          accessTokenHash: validTokenHash,
        },
      });

      vi.spyOn(paypalService, 'captureOrder').mockResolvedValue({
        status: 'COMPLETED',
        purchase_units: [
          {
            payments: {
              captures: [{ id: 'CAP-1', status: 'COMPLETED', amount: { value: '10.00', currency_code: 'EUR' } }],
            },
          },
        ],
      });

      await expect(
        paymentService.capturePayPalOrder('PAYPAL-ORD-111', validRawToken)
      ).rejects.toMatchObject({
        errorCode: 'ERR_PAYMENT_AMOUNT_MISMATCH',
        statusCode: 400,
      });
    });

    it('should reject capture when captured currency does not match internal order currency', async () => {
      vi.spyOn(prisma.payment, 'findFirst').mockResolvedValue({
        id: 'pay-1',
        provider: 'PAYPAL',
        providerOrderId: 'PAYPAL-ORD-111',
        paymentStatus: 'PENDING',
        order: {
          id: sampleOrderId,
          totalAmount: 349.00,
          currency: 'EUR',
          accessTokenHash: validTokenHash,
        },
      });

      vi.spyOn(paypalService, 'captureOrder').mockResolvedValue({
        status: 'COMPLETED',
        purchase_units: [
          {
            payments: {
              captures: [{ id: 'CAP-1', status: 'COMPLETED', amount: { value: '349.00', currency_code: 'USD' } }],
            },
          },
        ],
      });

      await expect(
        paymentService.capturePayPalOrder('PAYPAL-ORD-111', validRawToken)
      ).rejects.toMatchObject({
        errorCode: 'ERR_PAYMENT_CURRENCY_MISMATCH',
        statusCode: 400,
      });
    });

    it('should reject capture when capture ID is already associated with another payment', async () => {
      vi.spyOn(prisma.payment, 'findFirst')
        .mockResolvedValueOnce({
          id: 'pay-1',
          provider: 'PAYPAL',
          providerOrderId: 'PAYPAL-ORD-111',
          paymentStatus: 'PENDING',
          order: {
            id: sampleOrderId,
            totalAmount: 349.00,
            currency: 'EUR',
            accessTokenHash: validTokenHash,
          },
        })
        .mockResolvedValueOnce({
          id: 'pay-different',
          providerCaptureId: 'CAP-DUPLICATE',
        });

      vi.spyOn(paypalService, 'captureOrder').mockResolvedValue({
        status: 'COMPLETED',
        purchase_units: [
          {
            payments: {
              captures: [{ id: 'CAP-DUPLICATE', status: 'COMPLETED', amount: { value: '349.00', currency_code: 'EUR' } }],
            },
          },
        ],
      });

      await expect(
        paymentService.capturePayPalOrder('PAYPAL-ORD-111', validRawToken)
      ).rejects.toMatchObject({
        errorCode: 'ERR_DUPLICATE_CAPTURE_ID',
        statusCode: 409,
      });
    });
  });

  describe('3. Late Approval & Reconciliation Workflow', () => {
    it('should reconcile and consume inventory reservations if inventory is still available upon late capture', async () => {
      vi.spyOn(prisma.payment, 'findFirst')
        .mockResolvedValueOnce({
          id: 'pay-1',
          provider: 'PAYPAL',
          providerOrderId: 'PAYPAL-ORD-111',
          paymentStatus: 'PENDING',
          order: {
            id: sampleOrderId,
            orderStatus: 'PENDING',
            totalAmount: 349.00,
            currency: 'EUR',
            accessTokenHash: validTokenHash,
            items: [{ productId: sampleProductId, variantId: sampleVariantId }],
          },
        })
        .mockResolvedValueOnce(null); // No duplicate capture record found

      vi.spyOn(paypalService, 'captureOrder').mockResolvedValue({
        status: 'COMPLETED',
        purchase_units: [
          {
            payments: {
              captures: [{ id: 'CAP-123', status: 'COMPLETED', amount: { value: '349.00', currency_code: 'EUR' } }],
            },
          },
        ],
      });

      vi.spyOn(inventoryService, 'consumeReservations').mockResolvedValue({ success: true, consumedCount: 1 });

      vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
        const txMock = {
          payment: {
            update: vi.fn().mockResolvedValue({ id: 'pay-1', paymentStatus: 'PAID' }),
          },
          order: {
            update: vi.fn().mockResolvedValue({ id: sampleOrderId, paymentStatus: 'PAID', orderStatus: 'CONFIRMED' }),
          },
          orderStatusHistory: {
            create: vi.fn().mockResolvedValue({ id: 'hist-1' }),
          },
          inventoryReservation: {
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
        };
        return callback(txMock);
      });

      const result = await paymentService.capturePayPalOrder('PAYPAL-ORD-111', validRawToken);
      expect(result.order.paymentStatus).toBe('PAID');
      expect(result.order.orderStatus).toBe('CONFIRMED');
      expect(result.inventoryReallocated).toBe(false);
    });

    it('Scenario A/B: should record payment as PAID but flag order as PROCESSING (manual review) when stock was reallocated to Customer B', async () => {
      const customerAOrderId = sampleOrderId;
      const customerBOrderId = '44444444-4444-4444-4444-444444444444';

      vi.spyOn(prisma.payment, 'findFirst')
        .mockResolvedValueOnce({
          id: 'pay-A',
          provider: 'PAYPAL',
          providerOrderId: 'PAYPAL-ORD-A',
          paymentStatus: 'PENDING',
          order: {
            id: customerAOrderId,
            orderStatus: 'PENDING',
            totalAmount: 349.00,
            currency: 'EUR',
            accessTokenHash: validTokenHash,
            items: [{ productId: sampleProductId, variantId: sampleVariantId }],
          },
        })
        .mockResolvedValueOnce(null);

      vi.spyOn(paypalService, 'captureOrder').mockResolvedValue({
        status: 'COMPLETED',
        purchase_units: [
          {
            payments: {
              captures: [{ id: 'CAP-A-LATE', status: 'COMPLETED', amount: { value: '349.00', currency_code: 'EUR' } }],
            },
          },
        ],
      });

      // Mock row-level lock finding that Customer B holds an active reservation
      const mockTx = {
        inventoryReservation: {
          findMany: vi.fn().mockResolvedValue([]), // A's reservation already expired
          updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        orderItem: {
          findMany: vi.fn().mockResolvedValue([{ productId: sampleProductId, variantId: sampleVariantId }]),
        },
        $queryRaw: vi.fn()
          .mockResolvedValueOnce([{ id: sampleProductId, is_in_stock: true, name: 'Product' }]) // Product lock
          .mockResolvedValueOnce([{ id: sampleVariantId, in_stock: true }]) // Variant lock
          .mockResolvedValueOnce([{ id: 'res-B', order_id: customerBOrderId }]), // Active reservation held by Customer B!
      };

      // Real consumeReservations logic handles this safely:
      const reconResult = await inventoryService.consumeReservations(mockTx, customerAOrderId, [{ productId: sampleProductId, variantId: sampleVariantId }]);
      expect(reconResult.success).toBe(false);
      expect(reconResult.reason).toBe('INVENTORY_REALLOCATED');

      // Now verify payment service records payment as PAID without double-allocating inventory
      vi.spyOn(inventoryService, 'consumeReservations').mockResolvedValue(reconResult);

      let updatedOrderData = null;
      vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
        const txMock = {
          payment: {
            update: vi.fn().mockResolvedValue({ id: 'pay-A', paymentStatus: 'PAID' }),
          },
          order: {
            update: vi.fn().mockImplementation(({ data }) => {
              updatedOrderData = data;
              return { id: customerAOrderId, ...data };
            }),
          },
          orderStatusHistory: {
            create: vi.fn().mockResolvedValue({ id: 'hist-A' }),
          },
        };
        return callback(txMock);
      });

      const captureResult = await paymentService.capturePayPalOrder('PAYPAL-ORD-A', validRawToken);
      expect(captureResult.payment.paymentStatus).toBe('PAID');
      expect(captureResult.inventoryReallocated).toBe(true);
      expect(updatedOrderData.paymentStatus).toBe('PAID');
      expect(updatedOrderData.orderStatus).toBe('PROCESSING'); // Flagged for manual review, not false CONFIRMED
      expect(updatedOrderData.customerNotes).toContain('INVENTORY_REALLOCATED_ACTION_REQUIRED');
    });

    it('Scenario Consumed Collision: should reject late reconciliation when stock was already CONSUMED by another completed order', async () => {
      const customerAOrderId = sampleOrderId;
      const completedOrderId = '55555555-5555-5555-5555-555555555555';

      // Mock row-level lock finding that another order already CONSUMED this piece
      const mockTx = {
        inventoryReservation: {
          findMany: vi.fn().mockResolvedValue([]), // A's reservation already expired
          updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        orderItem: {
          findMany: vi.fn().mockResolvedValue([{ productId: sampleProductId, variantId: sampleVariantId }]),
        },
        $queryRaw: vi.fn()
          .mockResolvedValueOnce([{ id: sampleProductId, is_in_stock: true, name: 'Product' }]) // Product lock
          .mockResolvedValueOnce([{ id: sampleVariantId, in_stock: true }]) // Variant lock
          .mockResolvedValueOnce([{ id: 'res-CONSUMED', order_id: completedOrderId, status: 'CONSUMED' }]), // Consumed by another order!
      };

      const reconResult = await inventoryService.consumeReservations(mockTx, customerAOrderId, [{ productId: sampleProductId, variantId: sampleVariantId }]);
      expect(reconResult.success).toBe(false);
      expect(reconResult.reason).toBe('INVENTORY_REALLOCATED');
    });

    it('Scenario Recovery: should reconcile existing PayPal capture if DB transaction failed on initial attempt without charging twice', async () => {
      // Step 1: PayPal captured on payment gateway, but DB failed before marking PAID
      // Step 2: Next retry arrives with same paypalOrderId
      vi.spyOn(prisma.payment, 'findFirst')
        .mockResolvedValueOnce({
          id: 'pay-1',
          provider: 'PAYPAL',
          providerOrderId: 'PAYPAL-ORD-RETRY',
          paymentStatus: 'PENDING', // Still pending in local DB
          order: {
            id: sampleOrderId,
            orderStatus: 'PENDING',
            totalAmount: 349.00,
            currency: 'EUR',
            accessTokenHash: validTokenHash,
            items: [{ productId: sampleProductId }],
          },
        })
        .mockResolvedValueOnce(null); // No duplicate capture record

      // PayPal API responds with ORDER_ALREADY_CAPTURED or existing COMPLETED capture
      vi.spyOn(paypalService, 'captureOrder').mockResolvedValue({
        status: 'COMPLETED',
        purchase_units: [
          {
            payments: {
              captures: [{ id: 'CAP-EXISTING', status: 'COMPLETED', amount: { value: '349.00', currency_code: 'EUR' } }],
            },
          },
        ],
      });

      vi.spyOn(inventoryService, 'consumeReservations').mockResolvedValue({ success: true, consumedCount: 1 });

      vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
        const txMock = {
          payment: {
            update: vi.fn().mockResolvedValue({ id: 'pay-1', paymentStatus: 'PAID', providerCaptureId: 'CAP-EXISTING' }),
          },
          order: {
            update: vi.fn().mockResolvedValue({ id: sampleOrderId, paymentStatus: 'PAID', orderStatus: 'CONFIRMED' }),
          },
          orderStatusHistory: {
            create: vi.fn().mockResolvedValue({ id: 'hist-1' }),
          },
        };
        return callback(txMock);
      });

      // Retried capture call succeeds authoritatively without second charge
      const result = await paymentService.capturePayPalOrder('PAYPAL-ORD-RETRY', validRawToken);
      expect(result.payment.paymentStatus).toBe('PAID');
      expect(result.payment.providerCaptureId).toBe('CAP-EXISTING');
      expect(result.order.paymentStatus).toBe('PAID');
      expect(result.order.orderStatus).toBe('CONFIRMED');
    });
  });

  describe('4. Brand Consistency & Order Number Prefix', () => {
    it('should generate human-readable order numbers with AuraAdorn "AA-" prefix', () => {
      const orderNumber = orderService.generateOrderNumber();
      expect(orderNumber).toMatch(/^AA-\d{8}-[A-Z0-9]{4}$/);
    });
  });

  describe('5. Admin RBAC & Role Enforcement', () => {
    function generateAdminToken(role) {
      return jwt.sign(
        { id: 'admin-id-123', email: 'admin@auraadorn.com', role },
        env.JWT_SECRET,
        { expiresIn: '1h' }
      );
    }

    it('should reject store_manager attempting to update order status (403 Forbidden)', async () => {
      const token = generateAdminToken(ROLES.STORE_MANAGER);

      vi.spyOn(prisma.adminUser, 'findUnique').mockResolvedValue({
        id: 'admin-id-123',
        email: 'manager@auraadorn.com',
        role: ROLES.STORE_MANAGER,
        isActive: true,
      });

      const res = await request(app)
        .patch(`/api/v1/admin/orders/${sampleOrderId}/status`)
        .set('Authorization', `Bearer ${token}`)
        .send({ status: 'PROCESSING', note: 'Store manager attempt' });

      expect(res.status).toBe(403);
      expect(res.body.errorCode).toBe('ERR_FORBIDDEN');
    });

    it('should allow super_admin to update order status (200 OK)', async () => {
      const token = generateAdminToken(ROLES.SUPER_ADMIN);

      vi.spyOn(prisma.adminUser, 'findUnique').mockResolvedValue({
        id: 'admin-id-123',
        email: 'super@auraadorn.com',
        role: ROLES.SUPER_ADMIN,
        isActive: true,
      });

      vi.spyOn(orderService, 'updateOrderStatus').mockResolvedValue({
        id: sampleOrderId,
        orderStatus: 'PROCESSING',
      });

      const res = await request(app)
        .patch(`/api/v1/admin/orders/${sampleOrderId}/status`)
        .set('Authorization', `Bearer ${token}`)
        .send({ status: 'PROCESSING', note: 'Super admin update' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    it('should expose requiresManualReview and manualReviewReason in admin order details and listing', async () => {
      vi.spyOn(prisma.order, 'findUnique').mockResolvedValue({
        id: sampleOrderId,
        orderNumber: 'AA-20261128-4821',
        orderStatus: 'PROCESSING',
        paymentStatus: 'PAID',
        customerEmail: 'customer@example.com',
        customerName: 'Customer Name',
        totalAmount: 349.00,
        currency: 'EUR',
        items: [],
        payments: [{ id: 'p1', paymentStatus: 'PAID' }],
        statusHistory: [
          {
            id: 'h1',
            orderId: sampleOrderId,
            newStatus: 'PROCESSING',
            note: '[ALERT] Payment captured successfully (CAP-123), but inventory was reallocated to another customer during expired holding period.',
          },
        ],
        reservations: [],
      });

      const orderDetail = await orderService.getAdminOrderById(sampleOrderId);
      expect(orderDetail.requiresManualReview).toBe(true);
      expect(orderDetail.manualReviewReason).toContain('reallocated');

      vi.spyOn(prisma.order, 'count').mockResolvedValue(1);
      vi.spyOn(prisma.order, 'findMany').mockResolvedValue([
        {
          id: sampleOrderId,
          orderNumber: 'AA-20261128-4821',
          orderStatus: 'PROCESSING',
          paymentStatus: 'PAID',
          customerEmail: 'customer@example.com',
          customerName: 'Customer Name',
          totalAmount: 349.00,
          currency: 'EUR',
          items: [],
          payments: [{ id: 'p1', paymentStatus: 'PAID' }],
          statusHistory: [
            {
              id: 'h1',
              note: '[ALERT] Payment captured successfully (CAP-123), but inventory was reallocated to another customer.',
            },
          ],
        },
      ]);

      const listResult = await orderService.getAdminOrders({ requiresAttention: true });
      expect(listResult.orders[0].requiresManualReview).toBe(true);
      expect(listResult.orders[0].manualReviewReason).toContain('reallocated');
    });
  });

  describe('6. Storefront Route Guest Access Validation', () => {
    it('POST /api/v1/payments/paypal/create-order should return 401 if x-order-token is missing', async () => {
      const res = await request(app)
        .post('/api/v1/payments/paypal/create-order')
        .send({ orderId: sampleOrderId });

      expect(res.status).toBe(401);
      expect(res.body.errorCode).toBe('ERR_UNAUTHORIZED_PAYMENT');
    });
  });
});
