import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { paypalService } from '../src/services/paypal.service.js';
import { inventoryService } from '../src/services/inventory.service.js';
import { orderService } from '../src/services/order.service.js';
import { paymentService } from '../src/services/payment.service.js';

describe('Order & PayPal Sandbox Payment System Tests', () => {
  const sampleProductId = '11111111-1111-1111-1111-111111111111';
  const sampleVariantId = '22222222-2222-2222-2222-222222222222';
  const sampleOrderId = '33333333-3333-3333-3333-333333333333';

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('1. Currency & Pricing Integrity', () => {
    it('should reject PayPal payment initiation for PKR currency with ERR_PAYPAL_UNSUPPORTED_CURRENCY', async () => {
      const rawToken = 'sample-guest-token';
      const tokenHash = orderService.hashToken(rawToken);

      vi.spyOn(prisma.order, 'findUnique').mockResolvedValue({
        id: sampleOrderId,
        orderNumber: 'AA-20261128-TEST',
        currency: 'PKR',
        totalAmount: 150000,
        paymentStatus: 'PENDING',
        orderStatus: 'PENDING',
        accessTokenHash: tokenHash,
        items: [],
      });

      await expect(paymentService.createPayPalOrder(sampleOrderId, rawToken)).rejects.toMatchObject({
        errorCode: 'ERR_PAYPAL_UNSUPPORTED_CURRENCY',
        statusCode: 400,
      });
    });

    it('should calculate EUR checkout totals authoritatively on backend', async () => {
      vi.spyOn(prisma.siteSetting, 'findUnique').mockResolvedValue({
        singletonKey: 'global',
        shipping: { freeShippingThreshold: 250, standardShippingCost: 15 },
      });
      vi.spyOn(prisma.product, 'findUnique').mockResolvedValue({
        id: sampleProductId,
        sku: 'AVM-BKR-001',
        slug: 'milan-slate-leather-jacket',
        name: 'Milan Slate Leather Jacket',
        price: 349.0,
        salePrice: null,
        isPublished: true,
        isInStock: true,
        availableSizes: ['48-M'],
        prices: [],
        images: [{ url: 'https://example.com/jacket.jpg', sortOrder: 0 }],
        variants: [
          {
            id: sampleVariantId,
            productId: sampleProductId,
            sku: 'AVM-BKR-001-M',
            size: '48-M',
            color: 'Nero Black',
            inStock: true,
          },
        ],
      });

      const totals = await orderService.calculateCheckoutTotals(
        [{ productId: sampleProductId, variantId: sampleVariantId, quantity: 1 }],
        'GLOBAL'
      );

      expect(totals.currency).toBe('EUR');
      expect(totals.subtotal).toBe(349);
      // Threshold is 250, so shipping is free
      expect(totals.shippingAmount).toBe(0);
      expect(totals.totalAmount).toBe(349);
      expect(totals.items).toHaveLength(1);
      expect(totals.items[0].productName).toBe('Milan Slate Leather Jacket');
    });
  });

  describe('2. Inventory Reservation & Concurrency', () => {
    it('should reject invalid quantity < 1 with ERR_INVALID_RESERVATION_QUANTITY', async () => {
      const mockTx = {
        $queryRaw: vi.fn(),
      };

      await expect(
        inventoryService.reserveItems(
          mockTx,
          [{ productId: sampleProductId, quantity: 0 }],
          sampleOrderId
        )
      ).rejects.toMatchObject({
        errorCode: 'ERR_INVALID_RESERVATION_QUANTITY',
        statusCode: 400,
      });
    });

    it('should fail with ERR_VARIANT_PRODUCT_MISMATCH if variant belongs to another product', async () => {
      const mockTx = {
        $queryRaw: vi.fn()
          .mockResolvedValueOnce([{ id: sampleProductId, is_in_stock: true, is_published: true, name: 'Product 1' }]) // Product lock
          .mockResolvedValueOnce([{ id: sampleVariantId, product_id: 'different-product-id', in_stock: true }]), // Variant lock
      };

      await expect(
        inventoryService.reserveItems(
          mockTx,
          [{ productId: sampleProductId, variantId: sampleVariantId, quantity: 1 }],
          sampleOrderId
        )
      ).rejects.toMatchObject({
        errorCode: 'ERR_VARIANT_PRODUCT_MISMATCH',
        statusCode: 400,
      });
    });

    it('should reject reservation when conflicting active reservations exhaust available stock', async () => {
      const mockTx = {
        $queryRaw: vi.fn()
          .mockResolvedValueOnce([{ id: sampleProductId, is_in_stock: true, is_published: true, name: 'Product 1' }])
          .mockResolvedValueOnce([{ id: sampleVariantId, product_id: sampleProductId, in_stock: true, stock_quantity: 1 }])
          .mockResolvedValueOnce([{ id: 'res-other', order_id: 'other-order-id', quantity: 1, expires_at: new Date(Date.now() + 60000) }]),
      };

      await expect(
        inventoryService.reserveItems(
          mockTx,
          [{ productId: sampleProductId, variantId: sampleVariantId, quantity: 1 }],
          sampleOrderId
        )
      ).rejects.toMatchObject({
        errorCode: 'ERR_INSUFFICIENT_STOCK',
        statusCode: 409,
      });
    });
  });

  describe('3. PayPal Capture Idempotency & Order Status', () => {
    it('should return alreadyCaptured idempotently if payment is already PAID', async () => {
      vi.spyOn(prisma.payment, 'findFirst').mockResolvedValue({
        id: 'pay-123',
        provider: 'PAYPAL',
        providerOrderId: 'PAYPAL-ORD-111',
        paymentStatus: 'PAID',
        order: {
          id: sampleOrderId,
          orderNumber: 'AVM-20261128-4821',
          paymentStatus: 'PAID',
          orderStatus: 'CONFIRMED',
        },
      });

      const result = await paymentService.capturePayPalOrder('PAYPAL-ORD-111');
      expect(result.alreadyCaptured).toBe(true);
      expect(result.payment.paymentStatus).toBe('PAID');
    });

    it('should capture order and atomically transition order to CONFIRMED and payment to PAID', async () => {
      const rawToken = 'sample-guest-token';
      const tokenHash = orderService.hashToken(rawToken);

      vi.spyOn(prisma.payment, 'findFirst')
        .mockResolvedValueOnce({
          id: 'pay-123',
          provider: 'PAYPAL',
          providerOrderId: 'PAYPAL-ORD-111',
          paymentStatus: 'PENDING',
          order: {
            id: sampleOrderId,
            orderNumber: 'AA-20261128-4821',
            totalAmount: 349,
            currency: 'EUR',
            paymentStatus: 'PENDING',
            orderStatus: 'PENDING',
            accessTokenHash: tokenHash,
          },
        })
        .mockResolvedValueOnce(null); // No duplicate capture

      vi.spyOn(paypalService, 'captureOrder').mockResolvedValue({
        status: 'COMPLETED',
        purchase_units: [
          {
            reference_id: 'AA-20261128-4821',
            custom_id: sampleOrderId,
            payments: {
              captures: [{ id: 'CAP-999', status: 'COMPLETED', amount: { value: '349.00', currency_code: 'EUR' } }],
            },
          },
        ],
      });

      vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
        const txMock = {
          payment: {
            update: vi.fn().mockResolvedValue({
              id: 'pay-123',
              providerCaptureId: 'CAP-999',
              paymentStatus: 'PAID',
            }),
          },
          order: {
            update: vi.fn().mockResolvedValue({
              id: sampleOrderId,
              orderStatus: 'CONFIRMED',
              paymentStatus: 'PAID',
            }),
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

      const result = await paymentService.capturePayPalOrder('PAYPAL-ORD-111', rawToken);
      expect(result.order.paymentStatus).toBe('PAID');
      expect(result.order.orderStatus).toBe('CONFIRMED');
      expect(result.payment.providerCaptureId).toBe('CAP-999');
    });
  });

  describe('4. Webhook Verification & Out-of-Order Safety', () => {
    it('should reject unverified webhooks with ERR_WEBHOOK_VERIFICATION_FAILED', async () => {
      vi.spyOn(paypalService, 'verifyWebhookSignature').mockResolvedValue(false);

      await expect(
        paymentService.processWebhookEvent({}, { id: 'EVT-1', event_type: 'PAYMENT.CAPTURE.COMPLETED' })
      ).rejects.toMatchObject({
        errorCode: 'ERR_WEBHOOK_VERIFICATION_FAILED',
        statusCode: 401,
      });
    });

    it('should never mark order as PAID on CHECKOUT.ORDER.APPROVED webhook', async () => {
      vi.spyOn(paypalService, 'verifyWebhookSignature').mockResolvedValue(true);
      vi.spyOn(prisma.paymentWebhookEvent, 'findUnique').mockResolvedValue(null);
      vi.spyOn(prisma.paymentWebhookEvent, 'upsert').mockResolvedValue({ id: 'evt-rec-1' });
      vi.spyOn(prisma.paymentWebhookEvent, 'update').mockResolvedValue({ id: 'evt-rec-1' });
      const orderUpdateSpy = vi.spyOn(prisma.order, 'update');

      const result = await paymentService.processWebhookEvent(
        { 'paypal-transmission-id': 'mock-id' },
        { id: 'EVT-APPROVED-1', event_type: 'CHECKOUT.ORDER.APPROVED', resource: { id: 'PAYPAL-ORD-1' } }
      );

      expect(result.status).toBe('processed');
      // Must NOT update order to PAID
      expect(orderUpdateSpy).not.toHaveBeenCalled();
    });

    it('should handle duplicate webhook events idempotently', async () => {
      vi.spyOn(paypalService, 'verifyWebhookSignature').mockResolvedValue(true);
      vi.spyOn(prisma.paymentWebhookEvent, 'findUnique').mockResolvedValue({
        id: 'evt-rec-1',
        processingStatus: 'PROCESSED',
      });

      const result = await paymentService.processWebhookEvent(
        { 'paypal-transmission-id': 'mock-id' },
        { id: 'EVT-DUP-1', event_type: 'PAYMENT.CAPTURE.COMPLETED' }
      );

      expect(result.status).toBe('already_processed');
    });
  });

  describe('5. Guest Order Security & Access Token Hashing', () => {
    it('should verify guest order status using SHA-256 hash match without exposing hash in response', async () => {
      const rawToken = 'secret-raw-guest-token-12345';
      const tokenHash = orderService.hashToken(rawToken);

      vi.spyOn(prisma.order, 'findUnique').mockResolvedValue({
        id: sampleOrderId,
        orderNumber: 'AVM-20261128-4821',
        customerEmail: 'guest@example.com',
        customerName: 'Jean Valenti',
        totalAmount: 349,
        currency: 'EUR',
        orderStatus: 'CONFIRMED',
        paymentStatus: 'PAID',
        accessTokenHash: tokenHash,
        items: [],
        payments: [],
        statusHistory: [],
      });

      const order = await orderService.getPublicOrderStatus('AVM-20261128-4821', rawToken);
      expect(order.orderNumber).toBe('AVM-20261128-4821');
      expect(order.accessTokenHash).toBeUndefined(); // Hash stripped from public response
    });

    it('should reject guest status check when incorrect token is provided', async () => {
      vi.spyOn(prisma.order, 'findUnique').mockResolvedValue({
        id: sampleOrderId,
        orderNumber: 'AVM-20261128-4821',
        accessTokenHash: 'different-hash',
      });

      await expect(
        orderService.getPublicOrderStatus('AVM-20261128-4821', 'wrong-token')
      ).rejects.toMatchObject({
        errorCode: 'ERR_ORDER_NOT_FOUND',
        statusCode: 404,
      });
    });
  });

  describe('6. End-to-End Route Integration', () => {
    it('POST /api/v1/orders/checkout should validate input and return 201 with order and token', async () => {
      vi.spyOn(orderService, 'createCheckoutOrder').mockResolvedValue({
        order: {
          id: sampleOrderId,
          orderNumber: 'AVM-20261128-4821',
          totalAmount: 349,
          currency: 'EUR',
          orderStatus: 'PENDING',
          paymentStatus: 'PENDING',
        },
        rawAccessToken: 'raw-token-abc-123',
      });

      const res = await request(app)
        .post('/api/v1/orders/checkout')
        .send({
          customerEmail: 'giovanni@example.com',
          customerName: 'Giovanni Rossi',
          customerPhone: '+39 02 1234567',
          market: 'GLOBAL',
          shippingAddress: {
            firstName: 'Giovanni',
            lastName: 'Rossi',
            street: 'Via Montenapoleone 27',
            city: 'Milano',
            postalCode: '20121',
            country: 'Italy',
          },
          items: [
            {
              productId: sampleProductId,
              variantId: sampleVariantId,
              quantity: 1,
            },
          ],
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.order.orderNumber).toBe('AVM-20261128-4821');
      expect(res.body.data.accessToken).toBe('raw-token-abc-123');
    });

    it('GET /api/v1/orders/:orderNumber/status should return 401 if x-order-token is missing', async () => {
      const res = await request(app).get('/api/v1/orders/AVM-20261128-4821/status');
      expect(res.status).toBe(401);
      expect(res.body.errorCode).toBe('ERR_MISSING_ORDER_TOKEN');
    });

    it('POST /api/v1/payments/paypal/create-order should validate orderId', async () => {
      const res = await request(app)
        .post('/api/v1/payments/paypal/create-order')
        .send({ orderId: 'not-a-uuid' });

      expect(res.status).toBe(422);
    });

    it('POST /api/v1/payments/paypal/capture-order should validate paypalOrderId', async () => {
      const res = await request(app)
        .post('/api/v1/payments/paypal/capture-order')
        .send({ paypalOrderId: '' });

      expect(res.status).toBe(422);
    });
  });
});
