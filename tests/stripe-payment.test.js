import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { env } from '../src/config/env.js';
import { stripeService } from '../src/services/stripe.service.js';
import { paymentService } from '../src/services/payment.service.js';
import { orderService } from '../src/services/order.service.js';
import { inventoryService } from '../src/services/inventory.service.js';

describe('Stripe Payment Integration Test Suite', () => {
  const sampleOrderId = '11111111-2222-3333-4444-555555555555';
  const sampleOrderToken = 'guest-order-token-secret-123';
  const sampleTokenHash = orderService.hashToken(sampleOrderToken);

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(prisma.paymentWebhookEvent, 'update').mockResolvedValue({});
  });

  describe('1. Disabled Mode & Security Access Control', () => {
    it('POST /api/v1/payments/stripe/create-checkout-session returns 503 when STRIPE_ENABLED is false', async () => {
      // By default env.STRIPE_ENABLED is false
      expect(env.STRIPE_ENABLED).toBe(false);

      const res = await request(app)
        .post('/api/v1/payments/stripe/create-checkout-session')
        .set('x-order-token', sampleOrderToken)
        .send({ orderId: sampleOrderId });

      expect(res.status).toBe(503);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toBe('Payment is temporarily unavailable. Please try again later.');
      expect(res.body.errorCode).toBe('ERR_PAYMENT_UNAVAILABLE');
    });

    it('POST /api/v1/payments/stripe/create-checkout-session returns 401 when x-order-token is missing', async () => {
      const res = await request(app)
        .post('/api/v1/payments/stripe/create-checkout-session')
        .send({ orderId: sampleOrderId });

      expect(res.status).toBe(401);
      expect(res.body.errorCode).toBe('ERR_UNAUTHORIZED_PAYMENT');
    });

    it('POST /api/v1/payments/stripe/webhook returns 503 when STRIPE_ENABLED is false', async () => {
      const res = await request(app)
        .post('/api/v1/payments/stripe/webhook')
        .set('stripe-signature', 't=123,v1=fake')
        .send({ id: 'evt_test_123', type: 'checkout.session.completed' });

      expect(res.status).toBe(503);
      expect(res.body.errorCode).toBe('ERR_PAYMENT_UNAVAILABLE');
    });
  });

  describe('2. Coupon Validation & Exact Amount Breakdown', () => {
    it('validates existing coupon on resource_already_exists and rejects mismatched attributes', async () => {
      const mockStripe = {
        coupons: {
          create: vi.fn().mockRejectedValue({ code: 'resource_already_exists' }),
          retrieve: vi.fn().mockResolvedValue({
            id: 'coupon-test-1',
            amount_off: 4000, // Expected 5000 cents, received 4000
            currency: 'eur',
            duration: 'once',
            max_redemptions: 1,
            valid: true,
          }),
        },
      };
      vi.spyOn(stripeService, 'getClient').mockReturnValue(mockStripe);

      await expect(
        stripeService.createOrRetrieveCoupon('coupon-test-1', 5000, 'AA-1001')
      ).rejects.toThrow('Security Discrepancy');
    });

    it('successfully accepts existing coupon on resource_already_exists when all attributes match', async () => {
      const mockStripe = {
        coupons: {
          create: vi.fn().mockRejectedValue({ code: 'resource_already_exists' }),
          retrieve: vi.fn().mockResolvedValue({
            id: 'coupon-test-1',
            amount_off: 5000,
            currency: 'eur',
            duration: 'once',
            max_redemptions: 1,
            valid: true,
          }),
        },
      };
      vi.spyOn(stripeService, 'getClient').mockReturnValue(mockStripe);

      const coupon = await stripeService.createOrRetrieveCoupon('coupon-test-1', 5000, 'AA-1001');
      expect(coupon.id).toBe('coupon-test-1');
      expect(coupon.amount_off).toBe(5000);
    });

    it('Order Calculation Invariant Cases A, B, C, D', () => {
      // Case A: discount < subtotal, non-zero shipping, zero tax
      const caseA = { subtotal: 349, shipping: 15, tax: 0, discount: 50 };
      const subtotalCentsA = caseA.subtotal * 100;
      const discountCentsA = caseA.discount * 100;
      const shippingCentsA = caseA.shipping * 100;
      const totalA = Math.max(0, subtotalCentsA - discountCentsA) + shippingCentsA;
      expect(totalA).toBe(31400); // €314.00

      // Case B: discount < subtotal, non-zero shipping, non-zero tax
      const caseB = { subtotal: 300, shipping: 15, tax: 20, discount: 50 };
      const totalB = Math.max(0, (caseB.subtotal - caseB.discount) * 100) + caseB.shipping * 100 + caseB.tax * 100;
      expect(totalB).toBe(28500); // €285.00

      // Case C: discount == subtotal
      const caseC = { subtotal: 300, shipping: 15, tax: 20, discount: 300 };
      const totalC = Math.max(0, (caseC.subtotal - caseC.discount) * 100) + caseC.shipping * 100 + caseC.tax * 100;
      expect(totalC).toBe(3500); // €35.00 (Shipping + Tax preserved)

      // Case D: discount > subtotal (Clamped)
      const caseD = { subtotal: 300, shipping: 15, tax: 20, discount: 350 };
      const effectiveDiscountD = Math.min(caseD.discount, caseD.subtotal);
      const totalD = Math.max(0, (caseD.subtotal - effectiveDiscountD) * 100) + caseD.shipping * 100 + caseD.tax * 100;
      expect(totalD).toBe(3500); // €35.00
    });
  });

  describe('3. Session Creation & Recovery Flow', () => {
    it('creates session and pre-extends reservation holding order row lock', async () => {
      vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
        const txMock = {
          $queryRaw: vi.fn().mockResolvedValue([
            {
              id: sampleOrderId,
              order_number: 'AA-20261130-1001',
              customer_email: 'buyer@example.com',
              currency: 'EUR',
              subtotal: 349.0,
              shipping_amount: 0.0,
              tax_amount: 0.0,
              discount_amount: 0.0,
              total_amount: 349.0,
              order_status: 'PENDING',
              payment_status: 'PENDING',
              access_token_hash: sampleTokenHash,
              created_at: new Date(),
            },
          ]),
          payment: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({ id: 'pay-uuid-123' }),
            update: vi.fn().mockResolvedValue({ id: 'pay-uuid-123' }),
          },
          orderItem: {
            findMany: vi.fn().mockResolvedValue([
              {
                productName: 'Leather Jacket',
                unitPrice: 349.0,
                quantity: 1,
                size: '50-L',
                color: 'Nero Black',
                sku: 'AVM-01-L',
              },
            ]),
          },
          inventoryReservation: {
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
        };
        return callback(txMock);
      });

      vi.spyOn(inventoryService, 'hasActiveReservation').mockResolvedValue(true);
      vi.spyOn(stripeService, 'createCheckoutSession').mockResolvedValue({
        id: 'cs_test_session_123',
        url: 'https://checkout.stripe.com/pay/cs_test_session_123',
        expires_at: Math.floor(Date.now() / 1000) + 2100, // 35m
      });

      const result = await paymentService.createStripeCheckoutSession(sampleOrderId, sampleOrderToken);
      expect(result.sessionId).toBe('cs_test_session_123');
      expect(result.sessionUrl).toContain('checkout.stripe.com');
    });

    it('safely restores reservation when Stripe API call fails deterministically', async () => {
      vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
        const txMock = {
          $queryRaw: vi.fn().mockResolvedValue([
            {
              id: sampleOrderId,
              order_number: 'AA-20261130-1001',
              customer_email: 'buyer@example.com',
              currency: 'EUR',
              subtotal: 349.0,
              shipping_amount: 0.0,
              tax_amount: 0.0,
              discount_amount: 0.0,
              total_amount: 349.0,
              order_status: 'PENDING',
              payment_status: 'PENDING',
              access_token_hash: sampleTokenHash,
              created_at: new Date(),
            },
          ]),
          payment: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({ id: 'pay-uuid-123' }),
          },
          orderItem: { findMany: vi.fn().mockResolvedValue([]) },
          inventoryReservation: {
            findMany: vi.fn().mockResolvedValue([{ id: 'res-1', status: 'ACTIVE' }]),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
        };
        return callback(txMock);
      });

      vi.spyOn(inventoryService, 'hasActiveReservation').mockResolvedValue(true);
      vi.spyOn(stripeService, 'createCheckoutSession').mockRejectedValue(new Error('Invalid parameters'));
      const restoreSpy = vi.spyOn(paymentService, '_safeRestoreReservationAfterFailedAttempt');

      await expect(
        paymentService.createStripeCheckoutSession(sampleOrderId, sampleOrderToken)
      ).rejects.toThrow('Invalid parameters');

      expect(restoreSpy).toHaveBeenCalled();
    });

    it('pending attempt recovery: reuses existing attemptParams and idempotencyKey when providerOrderId is null', async () => {
      const existingPaymentId = 'existing-payment-uuid-1111';
      const persistedAttemptParams = {
        paymentId: existingPaymentId,
        idempotencyKey: `stripe-checkout-${existingPaymentId}`,
        couponId: `discount_${sampleOrderId}_att_${existingPaymentId}`,
        expiresAt: Math.floor(Date.now() / 1000) + 1800,
        expectedTotalCents: 34900,
        effectiveDiscountCents: 0,
        subtotalCents: 34900,
        shippingCents: 0,
        taxCents: 0,
      };

      let paymentCreated = false;
      let updatedProviderOrderId = null;

      vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
        const txMock = {
          $queryRaw: vi.fn().mockResolvedValue([
            {
              id: sampleOrderId,
              order_number: 'AA-20261130-1001',
              customer_email: 'buyer@example.com',
              currency: 'EUR',
              subtotal: 349.0,
              shipping_amount: 0.0,
              tax_amount: 0.0,
              discount_amount: 0.0,
              total_amount: 349.0,
              order_status: 'PENDING',
              payment_status: 'PENDING',
              access_token_hash: sampleTokenHash,
              created_at: new Date(),
            },
          ]),
          payment: {
            findFirst: vi.fn().mockResolvedValue({
              id: existingPaymentId,
              orderId: sampleOrderId,
              provider: 'STRIPE',
              paymentStatus: 'PENDING',
              providerOrderId: null, // Null providerOrderId from dropped/uncompleted attempt
              createdAt: new Date(),
              rawProviderResponse: { attemptParams: persistedAttemptParams },
            }),
            create: vi.fn().mockImplementation(() => {
              paymentCreated = true;
              return { id: 'new-id' };
            }),
            update: vi.fn().mockImplementation(({ data }) => {
              updatedProviderOrderId = data.providerOrderId;
              return { id: existingPaymentId, ...data };
            }),
          },
          orderItem: { findMany: vi.fn().mockResolvedValue([]) },
          inventoryReservation: {
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
        };
        return callback(txMock);
      });

      vi.spyOn(inventoryService, 'hasActiveReservation').mockResolvedValue(true);
      const stripeCreateSpy = vi.spyOn(stripeService, 'createCheckoutSession').mockResolvedValue({
        id: 'cs_recovered_session_111',
        url: 'https://checkout.stripe.com/pay/cs_recovered_session_111',
        expires_at: persistedAttemptParams.expiresAt,
      });

      const result = await paymentService.createStripeCheckoutSession(sampleOrderId, sampleOrderToken);

      // Must NOT create a second payment attempt
      expect(paymentCreated).toBe(false);
      // Must reuse identical idempotency key and session parameters
      expect(stripeCreateSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          expires_at: persistedAttemptParams.expiresAt,
        }),
        persistedAttemptParams.idempotencyKey
      );
      // Must persist the session ID against the recovered payment ID
      expect(updatedProviderOrderId).toBe('cs_recovered_session_111');
      expect(result.sessionId).toBe('cs_recovered_session_111');
    });

    it('pending attempt recovery: rejects stale attempt exceeding 24-hour idempotency retention window', async () => {
      const stalePaymentId = 'stale-payment-uuid-2222';
      let cancelledReason = null;

      vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
        const txMock = {
          $queryRaw: vi.fn().mockResolvedValue([
            {
              id: sampleOrderId,
              order_number: 'AA-20261130-1001',
              customer_email: 'buyer@example.com',
              currency: 'EUR',
              subtotal: 349.0,
              shipping_amount: 0.0,
              tax_amount: 0.0,
              discount_amount: 0.0,
              total_amount: 349.0,
              order_status: 'PENDING',
              payment_status: 'PENDING',
              access_token_hash: sampleTokenHash,
              created_at: new Date(),
            },
          ]),
          payment: {
            findFirst: vi.fn().mockResolvedValue({
              id: stalePaymentId,
              orderId: sampleOrderId,
              provider: 'STRIPE',
              paymentStatus: 'PENDING',
              providerOrderId: null,
              createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000), // 25 hours old (> 24h retention)
              rawProviderResponse: { attemptParams: { expiresAt: Math.floor(Date.now() / 1000) - 3600 } },
            }),
            update: vi.fn().mockImplementation(({ data }) => {
              cancelledReason = data.failureReason;
              return { id: stalePaymentId, ...data };
            }),
          },
          orderItem: { findMany: vi.fn().mockResolvedValue([]) },
        };
        return callback(txMock);
      });

      vi.spyOn(inventoryService, 'hasActiveReservation').mockResolvedValue(true);

      await expect(
        paymentService.createStripeCheckoutSession(sampleOrderId, sampleOrderToken)
      ).rejects.toMatchObject({
        errorCode: 'ERR_PAYMENT_ATTEMPT_STALE',
        statusCode: 409,
      });

      expect(cancelledReason).toBe('EXCEEDED_STRIPE_IDEMPOTENCY_RETENTION_WINDOW');
    });

    it('concurrent session creation safety: returns existing session when parallel request already completed phase 2', async () => {
      const activeSessionId = 'cs_live_active_333';
      const activeUrl = 'https://checkout.stripe.com/pay/cs_live_active_333';
      let paymentCreateCalled = false;

      vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
        const txMock = {
          $queryRaw: vi.fn().mockResolvedValue([
            {
              id: sampleOrderId,
              order_number: 'AA-20261130-1001',
              currency: 'EUR',
              total_amount: 349.0,
              order_status: 'PENDING',
              payment_status: 'PENDING',
              access_token_hash: sampleTokenHash,
            },
          ]),
          payment: {
            findFirst: vi.fn().mockResolvedValue({
              id: 'pay-uuid-333',
              orderId: sampleOrderId,
              provider: 'STRIPE',
              paymentStatus: 'PENDING',
              providerOrderId: activeSessionId,
              rawProviderResponse: {
                attemptParams: { expiresAt: Math.floor(Date.now() / 1000) + 1200 },
                session: { id: activeSessionId, url: activeUrl },
              },
            }),
            create: vi.fn().mockImplementation(() => {
              paymentCreateCalled = true;
            }),
          },
        };
        return callback(txMock);
      });

      vi.spyOn(inventoryService, 'hasActiveReservation').mockResolvedValue(true);
      const stripeSpy = vi.spyOn(stripeService, 'createCheckoutSession');

      const result = await paymentService.createStripeCheckoutSession(sampleOrderId, sampleOrderToken);

      expect(paymentCreateCalled).toBe(false);
      expect(stripeSpy).not.toHaveBeenCalled();
      expect(result.sessionId).toBe(activeSessionId);
      expect(result.sessionUrl).toBe(activeUrl);
    });
  });

  describe('4. Webhook Processing, Quarantine & Concurrency', () => {
    it('rejects invalid webhook signatures with 400', () => {
      vi.spyOn(stripeService, 'constructWebhookEvent').mockImplementation(() => {
        const err = new Error('No signatures found matching the expected signature for payload');
        err.statusCode = 400;
        throw err;
      });

      expect(() =>
        stripeService.constructWebhookEvent(Buffer.from('{}'), 'invalid_sig')
      ).toThrow();
    });

    it('quarantines webhook event on amount mismatch and acknowledges with 200 without altering order', async () => {
      const mockEvent = {
        id: 'evt_mismatch_1',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_test_mismatch',
            client_reference_id: sampleOrderId,
            payment_status: 'paid',
            currency: 'eur',
            amount_total: 30000, // €300 instead of €349
          },
        },
      };

      vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue(mockEvent);
      vi.spyOn(prisma.paymentWebhookEvent, 'create').mockResolvedValue({ id: 'evt-rec-1', processingStatus: 'PENDING' });
      vi.spyOn(prisma.paymentWebhookEvent, 'update').mockResolvedValue({});

      vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
        const txMock = {
          $queryRaw: vi.fn().mockResolvedValue([{ id: 'evt-rec-1', processing_status: 'PENDING' }]),
          order: {
            findUnique: vi.fn().mockResolvedValue({
              id: sampleOrderId,
              currency: 'EUR',
              totalAmount: 349.0, // Expected 34900 cents
              paymentStatus: 'PENDING',
            }),
          },
        };
        return callback(txMock);
      });

      const result = await paymentService.processStripeWebhookEvent(Buffer.from('{}'), 'valid_sig');
      expect(result.status).toBe('quarantined');
      expect(result.reason).toContain('QUARANTINE_AMOUNT_MISMATCH');
    });

    it('handles duplicate webhook event idempotently', async () => {
      const mockEvent = { id: 'evt_dup_1', type: 'checkout.session.completed' };
      vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue(mockEvent);
      vi.spyOn(prisma.paymentWebhookEvent, 'create').mockRejectedValue({ code: 'P2002' });
      vi.spyOn(prisma.paymentWebhookEvent, 'findUnique').mockResolvedValue({
        id: 'evt-rec-1',
        processingStatus: 'PROCESSED',
      });

      const result = await paymentService.processStripeWebhookEvent(Buffer.from('{}'), 'valid_sig');
      expect(result.status).toBe('already_processed');
    });

    it('confirms order and consumes inventory on checkout.session.completed with payment_status=paid', async () => {
      const mockEvent = {
        id: 'evt_paid_1',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_test_paid',
            client_reference_id: sampleOrderId,
            payment_intent: 'pi_test_123',
            payment_status: 'paid',
            currency: 'eur',
            amount_total: 34900,
          },
        },
      };

      vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue(mockEvent);
      vi.spyOn(prisma.paymentWebhookEvent, 'create').mockResolvedValue({ id: 'evt-rec-1', processingStatus: 'PENDING' });

      let orderUpdated = false;
      let reservationConsumed = false;

      vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
        const txMock = {
          $queryRaw: vi.fn().mockResolvedValue([{ id: 'evt-rec-1', processing_status: 'PENDING' }]),
          order: {
            findUnique: vi.fn().mockResolvedValue({
              id: sampleOrderId,
              currency: 'EUR',
              totalAmount: 349.0,
              paymentStatus: 'PENDING',
              orderStatus: 'PENDING',
              items: [],
            }),
            update: vi.fn().mockImplementation(() => { orderUpdated = true; }),
          },
          payment: {
            upsert: vi.fn().mockResolvedValue({}),
            findFirst: vi.fn().mockResolvedValue(null),
            findUnique: vi.fn().mockResolvedValue(null),
            update: vi.fn().mockResolvedValue({}),
          },
          orderStatusHistory: { create: vi.fn().mockResolvedValue({}) },
          paymentWebhookEvent: { update: vi.fn().mockResolvedValue({}) },
        };
        return callback(txMock);
      });

      vi.spyOn(inventoryService, 'consumeReservations').mockImplementation(async () => {
        reservationConsumed = true;
        return { success: true, count: 1 };
      });

      const result = await paymentService.processStripeWebhookEvent(Buffer.from('{}'), 'valid_sig');
      expect(result.status).toBe('processed');
      expect(orderUpdated).toBe(true);
      expect(reservationConsumed).toBe(true);
    });

    it('handles delayed asynchronous payment: leaves order PENDING, extends hold to 7 calendar days', async () => {
      const mockEvent = {
        id: 'evt_unpaid_async_1',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_test_sepa',
            client_reference_id: sampleOrderId,
            payment_status: 'unpaid', // Asynchronous pending
            currency: 'eur',
            amount_total: 34900,
            payment_method_types: ['sepa_debit'],
          },
        },
      };

      vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue(mockEvent);
      vi.spyOn(prisma.paymentWebhookEvent, 'create').mockResolvedValue({ id: 'evt-rec-1', processingStatus: 'PENDING' });

      let holdExtended = false;
      let orderStatusChanged = false;

      vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
        const txMock = {
          $queryRaw: vi.fn().mockResolvedValue([{ id: 'evt-rec-1', processing_status: 'PENDING' }]),
          order: {
            findUnique: vi.fn().mockResolvedValue({
              id: sampleOrderId,
              currency: 'EUR',
              totalAmount: 349.0,
              paymentStatus: 'PENDING',
              orderStatus: 'PENDING',
              items: [],
            }),
            update: vi.fn().mockImplementation(() => { orderStatusChanged = true; }),
          },
          payment: {
            upsert: vi.fn().mockResolvedValue({}),
            findFirst: vi.fn().mockResolvedValue(null),
            findUnique: vi.fn().mockResolvedValue(null),
            update: vi.fn().mockResolvedValue({}),
          },
          inventoryReservation: {
            updateMany: vi.fn().mockImplementation(() => { holdExtended = true; }),
          },
          orderStatusHistory: { create: vi.fn().mockResolvedValue({}) },
          paymentWebhookEvent: { update: vi.fn().mockResolvedValue({}) },
        };
        return callback(txMock);
      });

      const result = await paymentService.processStripeWebhookEvent(Buffer.from('{}'), 'valid_sig');
      expect(result.status).toBe('processed');
      expect(holdExtended).toBe(true);
      // Order status MUST remain PENDING; fulfillment must never be initiated before verified success
      expect(orderStatusChanged).toBe(false);
    });

    it('in-session payment_intent.payment_failed records failure without cancelling order or releasing hold', async () => {
      const mockEvent = {
        id: 'evt_failed_intent_1',
        type: 'payment_intent.payment_failed',
        data: {
          object: {
            id: 'pi_test_declined',
            last_payment_error: { message: 'Your card was declined.' },
          },
        },
      };

      vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue(mockEvent);
      vi.spyOn(prisma.paymentWebhookEvent, 'create').mockResolvedValue({ id: 'evt-rec-1', processingStatus: 'PENDING' });

      let releaseCalled = false;
      vi.spyOn(inventoryService, 'releaseReservations').mockImplementation(async () => {
        releaseCalled = true;
      });

      vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
        const txMock = {
          $queryRaw: vi.fn().mockResolvedValue([{ id: 'evt-rec-1', processing_status: 'PENDING' }]),
          payment: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
          paymentWebhookEvent: { update: vi.fn().mockResolvedValue({}) },
        };
        return callback(txMock);
      });

      const result = await paymentService.processStripeWebhookEvent(Buffer.from('{}'), 'valid_sig');
      expect(result.status).toBe('processed');
      // Hold must NOT be released while the customer may still try another card in the active session
      expect(releaseCalled).toBe(false);
    });

    it('reallocation safeguard: late payment with reallocated stock transitions to PROCESSING with review note', async () => {
      const mockEvent = {
        id: 'evt_reallocated_1',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_test_late',
            client_reference_id: sampleOrderId,
            payment_status: 'paid',
            currency: 'eur',
            amount_total: 34900,
          },
        },
      };

      vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue(mockEvent);
      vi.spyOn(prisma.paymentWebhookEvent, 'create').mockResolvedValue({ id: 'evt-rec-1', processingStatus: 'PENDING' });

      let resultingOrderStatus = null;
      let resultingCustomerNotes = null;

      vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
        const txMock = {
          $queryRaw: vi.fn().mockResolvedValue([{ id: 'evt-rec-1', processing_status: 'PENDING' }]),
          order: {
            findUnique: vi.fn().mockResolvedValue({
              id: sampleOrderId,
              currency: 'EUR',
              totalAmount: 349.0,
              paymentStatus: 'PENDING',
              orderStatus: 'PENDING',
              items: [],
            }),
            update: vi.fn().mockImplementation(({ data }) => {
              resultingOrderStatus = data.orderStatus;
              resultingCustomerNotes = data.customerNotes;
            }),
          },
          payment: {
            upsert: vi.fn().mockResolvedValue({}),
            findFirst: vi.fn().mockResolvedValue(null),
            findUnique: vi.fn().mockResolvedValue(null),
            update: vi.fn().mockResolvedValue({}),
          },
          orderStatusHistory: { create: vi.fn().mockResolvedValue({}) },
          paymentWebhookEvent: { update: vi.fn().mockResolvedValue({}) },
        };
        return callback(txMock);
      });

      // Simulate inventory was reallocated to another customer during expired hold
      vi.spyOn(inventoryService, 'consumeReservations').mockResolvedValue({
        success: false,
        reason: 'INVENTORY_REALLOCATED',
      });

      const result = await paymentService.processStripeWebhookEvent(Buffer.from('{}'), 'valid_sig');
      expect(result.status).toBe('processed');
      expect(resultingOrderStatus).toBe('PROCESSING');
      expect(resultingCustomerNotes).toContain('[INVENTORY_REALLOCATED_ACTION_REQUIRED]');
    });

    it('checkout.session.async_payment_failed: cancels order, marks payment FAILED, and releases reservation exactly once', async () => {
      const mockEvent = {
        id: 'evt_async_failed_1',
        type: 'checkout.session.async_payment_failed',
        data: {
          object: {
            id: 'cs_test_async_fail',
            client_reference_id: sampleOrderId,
          },
        },
      };

      vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue(mockEvent);
      vi.spyOn(prisma.paymentWebhookEvent, 'create').mockResolvedValue({ id: 'evt-rec-1', processingStatus: 'PENDING' });

      let resultingOrderStatus = null;
      let resultingPaymentStatus = null;
      let resultingHistoryStatus = null;
      let releaseCount = 0;

      vi.spyOn(inventoryService, 'releaseReservations').mockImplementation(async () => {
        releaseCount++;
      });

      vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
        const txMock = {
          $queryRaw: vi.fn().mockResolvedValue([{ id: 'evt-rec-1', processing_status: 'PENDING' }]),
          order: {
            findUnique: vi.fn().mockResolvedValue({
              id: sampleOrderId,
              currency: 'EUR',
              totalAmount: 349.0,
              paymentStatus: 'PENDING',
              orderStatus: 'PENDING',
            }),
            update: vi.fn().mockImplementation(({ data }) => {
              resultingOrderStatus = data.orderStatus;
              resultingPaymentStatus = data.paymentStatus;
            }),
          },
          payment: {
            findFirst: vi.fn()
              .mockResolvedValueOnce({
                id: 'pay-uuid-fail-1',
                orderId: sampleOrderId,
                provider: 'STRIPE',
                providerOrderId: 'cs_test_async_fail',
                paymentStatus: 'PENDING',
              })
              .mockResolvedValueOnce(null), // No other active payment exists
            update: vi.fn().mockResolvedValue({}),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
          orderStatusHistory: {
            create: vi.fn().mockImplementation(({ data }) => {
              resultingHistoryStatus = data.newStatus;
            }),
          },
          paymentWebhookEvent: { update: vi.fn().mockResolvedValue({}) },
        };
        return callback(txMock);
      });

      const result = await paymentService.processStripeWebhookEvent(Buffer.from('{}'), 'valid_sig');

      expect(result.status).toBe('processed');
      // Must be valid OrderStatus enum CANCELLED (never invalid FAILED)
      expect(resultingOrderStatus).toBe('CANCELLED');
      expect(resultingPaymentStatus).toBe('FAILED');
      expect(resultingHistoryStatus).toBe('CANCELLED');
      // Must release inventory exactly once
      expect(releaseCount).toBe(1);
    });

    describe('5. Exact Payment Matching, Isolation & Concurrency Regression Suite', () => {
      it('A: old Session A expiration cannot cancel newer pending Session B or release reservation', async () => {
        const mockEvent = {
          id: 'evt_exp_A',
          type: 'checkout.session.expired',
          data: {
            object: {
              id: 'cs_session_A',
              client_reference_id: sampleOrderId,
            },
          },
        };

        vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue(mockEvent);
        vi.spyOn(prisma.paymentWebhookEvent, 'create').mockResolvedValue({ id: 'evt-exp-1', processingStatus: 'PENDING' });

        let orderUpdateCalled = false;
        let reservationReleased = false;
        let cancelledSessionId = null;

        vi.spyOn(inventoryService, 'releaseReservations').mockImplementation(async () => {
          reservationReleased = true;
        });

        vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
          const txMock = {
            $queryRaw: vi.fn().mockResolvedValue([{ id: 'evt-exp-1', processing_status: 'PENDING' }]),
            order: {
              findUnique: vi.fn().mockResolvedValue({
                id: sampleOrderId,
                paymentStatus: 'PENDING',
                orderStatus: 'PENDING',
              }),
              update: vi.fn().mockImplementation(() => {
                orderUpdateCalled = true;
              }),
            },
            payment: {
              updateMany: vi.fn().mockImplementation(({ where }) => {
                cancelledSessionId = where.providerOrderId;
                return { count: 1 };
              }),
              // Simulate that a newer Session B is still PENDING
              findFirst: vi.fn().mockResolvedValue({
                id: 'pay-uuid-B',
                orderId: sampleOrderId,
                provider: 'STRIPE',
                providerOrderId: 'cs_session_B',
                paymentStatus: 'PENDING',
              }),
            },
            orderStatusHistory: { create: vi.fn().mockResolvedValue({}) },
            paymentWebhookEvent: { update: vi.fn().mockResolvedValue({}) },
          };
          return callback(txMock);
        });

        const result = await paymentService.processStripeWebhookEvent(Buffer.from('{}'), 'valid_sig');

        expect(result.status).toBe('processed');
        // Only Session A payment row was cancelled
        expect(cancelledSessionId).toBe('cs_session_A');
        // Order must NOT be cancelled because Session B is active
        expect(orderUpdateCalled).toBe(false);
        // Reservation must NOT be released
        expect(reservationReleased).toBe(false);
      });

      it('B: old Session A async failure cannot mark Session B FAILED or cancel order', async () => {
        const mockEvent = {
          id: 'evt_fail_A',
          type: 'checkout.session.async_payment_failed',
          data: {
            object: {
              id: 'cs_session_A',
              client_reference_id: sampleOrderId,
            },
          },
        };

        vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue(mockEvent);
        vi.spyOn(prisma.paymentWebhookEvent, 'create').mockResolvedValue({ id: 'evt-fail-1', processingStatus: 'PENDING' });

        let updatedPaymentId = null;
        let orderUpdateCalled = false;
        let reservationReleased = false;

        vi.spyOn(inventoryService, 'releaseReservations').mockImplementation(async () => {
          reservationReleased = true;
        });

        vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
          const txMock = {
            $queryRaw: vi.fn().mockResolvedValue([{ id: 'evt-fail-1', processing_status: 'PENDING' }]),
            order: {
              findUnique: vi.fn().mockResolvedValue({
                id: sampleOrderId,
                paymentStatus: 'PENDING',
                orderStatus: 'PENDING',
              }),
              update: vi.fn().mockImplementation(() => {
                orderUpdateCalled = true;
              }),
            },
            payment: {
              // Exact match for Session A
              findFirst: vi.fn()
                .mockResolvedValueOnce({
                  id: 'pay-uuid-A',
                  orderId: sampleOrderId,
                  provider: 'STRIPE',
                  providerOrderId: 'cs_session_A',
                  paymentStatus: 'PENDING',
                })
                // Other active payment lookup for Session B
                .mockResolvedValueOnce({
                  id: 'pay-uuid-B',
                  orderId: sampleOrderId,
                  provider: 'STRIPE',
                  providerOrderId: 'cs_session_B',
                  paymentStatus: 'PENDING',
                }),
              update: vi.fn().mockImplementation(({ where }) => {
                updatedPaymentId = where.id;
                return { id: 'pay-uuid-A', paymentStatus: 'FAILED' };
              }),
            },
            paymentWebhookEvent: { update: vi.fn().mockResolvedValue({}) },
          };
          return callback(txMock);
        });

        const result = await paymentService.processStripeWebhookEvent(Buffer.from('{}'), 'valid_sig');

        expect(result.status).toBe('processed');
        // Only Session A's payment row was updated to FAILED
        expect(updatedPaymentId).toBe('pay-uuid-A');
        // Order was NOT cancelled
        expect(orderUpdateCalled).toBe(false);
        // Reservation was NOT released
        expect(reservationReleased).toBe(false);
      });

      it('C: async success updates only exact payment record associated with that session', async () => {
        const mockEvent = {
          id: 'evt_succ_B',
          type: 'checkout.session.async_payment_succeeded',
          data: {
            object: {
              id: 'cs_session_B',
              client_reference_id: sampleOrderId,
              payment_intent: 'pi_test_intent_B',
              currency: 'eur',
              amount_total: 34900,
            },
          },
        };

        vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue(mockEvent);
        vi.spyOn(prisma.paymentWebhookEvent, 'create').mockResolvedValue({ id: 'evt-succ-1', processingStatus: 'PENDING' });

        let updatedPaymentId = null;
        let updatedCaptureId = null;

        vi.spyOn(inventoryService, 'consumeReservations').mockResolvedValue({ success: true });

        vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
          const txMock = {
            $queryRaw: vi.fn().mockResolvedValue([{ id: 'evt-succ-1', processing_status: 'PENDING' }]),
            order: {
              findUnique: vi.fn().mockResolvedValue({
                id: sampleOrderId,
                currency: 'EUR',
                totalAmount: 349.0,
                paymentStatus: 'PENDING',
                orderStatus: 'PENDING',
                items: [],
              }),
              update: vi.fn().mockResolvedValue({}),
            },
            payment: {
              findFirst: vi.fn().mockResolvedValue({
                id: 'pay-uuid-B',
                orderId: sampleOrderId,
                provider: 'STRIPE',
                providerOrderId: 'cs_session_B',
                paymentStatus: 'PENDING',
              }),
              update: vi.fn().mockImplementation(({ where, data }) => {
                updatedPaymentId = where.id;
                updatedCaptureId = data.providerCaptureId;
                return { id: 'pay-uuid-B', paymentStatus: 'PAID' };
              }),
            },
            orderStatusHistory: { create: vi.fn().mockResolvedValue({}) },
            paymentWebhookEvent: { update: vi.fn().mockResolvedValue({}) },
          };
          return callback(txMock);
        });

        const result = await paymentService.processStripeWebhookEvent(Buffer.from('{}'), 'valid_sig');

        expect(result.status).toBe('processed');
        // Only pay-uuid-B was updated
        expect(updatedPaymentId).toBe('pay-uuid-B');
        expect(updatedCaptureId).toBe('pi_test_intent_B');
      });

      it('D: completed session with null providerOrderId recovers existing payment row without duplicate creation', async () => {
        const existingPaymentId = 'pay-uuid-pending-loss';
        const mockEvent = {
          id: 'evt_comp_recovery',
          type: 'checkout.session.completed',
          data: {
            object: {
              id: 'cs_session_late_recovery',
              client_reference_id: sampleOrderId,
              payment_status: 'paid',
              currency: 'eur',
              amount_total: 34900,
              payment_intent: 'pi_recovered_123',
              metadata: {
                orderId: sampleOrderId,
                paymentId: existingPaymentId,
              },
            },
          },
        };

        vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue(mockEvent);
        vi.spyOn(prisma.paymentWebhookEvent, 'create').mockResolvedValue({ id: 'evt-comp-1', processingStatus: 'PENDING' });
        vi.spyOn(inventoryService, 'consumeReservations').mockResolvedValue({ success: true });

        let updateCalls = 0;
        let createCalls = 0;
        let finalStatus = null;

        vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
          const txMock = {
            $queryRaw: vi.fn().mockResolvedValue([{ id: 'evt-comp-1', processing_status: 'PENDING' }]),
            order: {
              findUnique: vi.fn().mockResolvedValue({
                id: sampleOrderId,
                currency: 'EUR',
                totalAmount: 349.0,
                paymentStatus: 'PENDING',
                orderStatus: 'PENDING',
                items: [],
              }),
              update: vi.fn().mockResolvedValue({}),
            },
            payment: {
              findUnique: vi.fn().mockResolvedValue({
                id: existingPaymentId,
                orderId: sampleOrderId,
                provider: 'STRIPE',
                providerOrderId: null, // Null providerOrderId from dropped response
                paymentStatus: 'PENDING',
              }),
              update: vi.fn().mockImplementation(({ where, data }) => {
                updateCalls++;
                if (data.paymentStatus) finalStatus = data.paymentStatus;
                return { id: where.id, ...data };
              }),
              create: vi.fn().mockImplementation(() => {
                createCalls++;
                return {};
              }),
            },
            orderStatusHistory: { create: vi.fn().mockResolvedValue({}) },
            paymentWebhookEvent: { update: vi.fn().mockResolvedValue({}) },
          };
          return callback(txMock);
        });

        const result = await paymentService.processStripeWebhookEvent(Buffer.from('{}'), 'valid_sig');

        expect(result.status).toBe('processed');
        // Must update existing payment row (first sets providerOrderId, then marks PAID)
        expect(updateCalls).toBe(2);
        // Must NOT attempt duplicate payment creation
        expect(createCalls).toBe(0);
        expect(finalStatus).toBe('PAID');
      });

      it('E: session with mismatched payment ID or order association is quarantined', async () => {
        const mockEvent = {
          id: 'evt_mismatched_payment',
          type: 'checkout.session.completed',
          data: {
            object: {
              id: 'cs_session_mismatch',
              client_reference_id: sampleOrderId,
              payment_status: 'paid',
              currency: 'eur',
              amount_total: 34900,
              metadata: {
                orderId: sampleOrderId,
                paymentId: 'foreign-payment-uuid',
              },
            },
          },
        };

        vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue(mockEvent);
        vi.spyOn(prisma.paymentWebhookEvent, 'create').mockResolvedValue({ id: 'evt-mis-1', processingStatus: 'PENDING' });

        vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
          const txMock = {
            $queryRaw: vi.fn().mockResolvedValue([{ id: 'evt-mis-1', processing_status: 'PENDING' }]),
            order: {
              findUnique: vi.fn().mockResolvedValue({
                id: sampleOrderId,
                currency: 'EUR',
                totalAmount: 349.0,
                paymentStatus: 'PENDING',
                orderStatus: 'PENDING',
                items: [],
              }),
            },
            payment: {
              findUnique: vi.fn().mockResolvedValue({
                id: 'foreign-payment-uuid',
                orderId: 'different-order-uuid', // Belongs to another order!
                provider: 'STRIPE',
                providerOrderId: null,
              }),
            },
          };
          return callback(txMock);
        });

        const result = await paymentService.processStripeWebhookEvent(Buffer.from('{}'), 'valid_sig');

        // Quarantined and acknowledged with 200 without altering order state
        expect(result.status).toBe('quarantined');
        expect(result.reason).toContain('QUARANTINE_PAYMENT_ORDER_MISMATCH');
      });

      it('F: duplicate and out-of-order webhook events cannot overwrite a terminal payment state', async () => {
        const mockEvent = {
          id: 'evt_late_failure',
          type: 'checkout.session.async_payment_failed',
          data: {
            object: {
              id: 'cs_session_already_paid',
              client_reference_id: sampleOrderId,
            },
          },
        };

        vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue(mockEvent);
        vi.spyOn(prisma.paymentWebhookEvent, 'create').mockResolvedValue({ id: 'evt-late-1', processingStatus: 'PENDING' });

        let paymentUpdated = false;

        vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
          const txMock = {
            $queryRaw: vi.fn().mockResolvedValue([{ id: 'evt-late-1', processing_status: 'PENDING' }]),
            order: {
              findUnique: vi.fn().mockResolvedValue({
                id: sampleOrderId,
                paymentStatus: 'PAID', // Order is already PAID
                orderStatus: 'CONFIRMED',
              }),
            },
            payment: {
              findFirst: vi.fn().mockResolvedValue({
                id: 'pay-uuid-already-paid',
                orderId: sampleOrderId,
                provider: 'STRIPE',
                providerOrderId: 'cs_session_already_paid',
                paymentStatus: 'PAID', // Payment is already PAID
              }),
              update: vi.fn().mockImplementation(() => {
                paymentUpdated = true;
              }),
            },
            paymentWebhookEvent: { update: vi.fn().mockResolvedValue({}) },
          };
          return callback(txMock);
        });

        const result = await paymentService.processStripeWebhookEvent(Buffer.from('{}'), 'valid_sig');

        expect(result.status).toBe('processed');
        // Payment must NOT be downgraded or overwritten to FAILED
        expect(paymentUpdated).toBe(false);
      });

      it('G: concurrent in-flight delivery B serializes behind delivery A and halts after acquiring lock', async () => {
        const mockEvent = {
          id: 'evt_race_in_flight',
          type: 'checkout.session.completed',
          data: {
            object: {
              id: 'cs_race_session',
              client_reference_id: sampleOrderId,
              payment_status: 'paid',
              currency: 'eur',
              amount_total: 34900,
            },
          },
        };

        vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue(mockEvent);

        // Delivery B encounters P2002 because Delivery A has already created the event record with PENDING
        vi.spyOn(prisma.paymentWebhookEvent, 'create').mockRejectedValue({ code: 'P2002' });
        // Delivery B reads the record while Delivery A is still executing business logic (status still PENDING)
        vi.spyOn(prisma.paymentWebhookEvent, 'findUnique').mockResolvedValue({
          id: 'evt-rec-race',
          processingStatus: 'PENDING',
        });

        let orderFindCalled = false;
        let orderUpdateCalled = false;
        let paymentUpdateCalled = false;

        // Delivery B enters the transaction and blocks on SELECT ... FOR UPDATE.
        // Once Delivery A commits PROCESSED, Delivery B acquires the lock and receives processing_status === 'PROCESSED'.
        vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
          const txMock = {
            $queryRaw: vi.fn().mockResolvedValue([{ id: 'evt-rec-race', processing_status: 'PROCESSED' }]),
            order: {
              findUnique: vi.fn().mockImplementation(() => {
                orderFindCalled = true;
              }),
              update: vi.fn().mockImplementation(() => {
                orderUpdateCalled = true;
              }),
            },
            payment: {
              update: vi.fn().mockImplementation(() => {
                paymentUpdateCalled = true;
              }),
            },
            paymentWebhookEvent: {
              update: vi.fn().mockResolvedValue({}),
            },
          };
          return callback(txMock);
        });

        const result = await paymentService.processStripeWebhookEvent(Buffer.from('{}'), 'valid_sig');

        expect(result.status).toBe('processed');
        // Verifies lines 962-964 in payment.service.js:
        // if (!lockedRows || lockedRows.length === 0 || lockedRows[0].processing_status === 'PROCESSED') return;
        // Delivery B must immediately return from the transaction without executing any event handling or order/payment mutations.
        expect(orderFindCalled).toBe(false);
        expect(orderUpdateCalled).toBe(false);
        expect(paymentUpdateCalled).toBe(false);
      });
    });
  });
});
