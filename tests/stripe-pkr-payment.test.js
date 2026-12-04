import { describe, it, expect, vi, beforeEach } from 'vitest';
import { prisma } from '../src/lib/prisma.js';
import { SettingsService } from '../src/services/settings.service.js';
import { orderService, resolveShippingConfigForCurrency } from '../src/services/order.service.js';
import { paymentService } from '../src/services/payment.service.js';
import { stripeService, toStripeMinorUnits } from '../src/services/stripe.service.js';
import { inventoryService } from '../src/services/inventory.service.js';

describe('PKR & Multi-Currency Stripe Checkout Test Suite', () => {
  const sampleOrderId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const sampleProductId = '6e38ea2f-b550-4b4b-bc0c-e1a9416ff9fa';
  const sampleVariantId = '3df436c0-1907-49f0-9659-882a1372ea5f';
  const sampleOrderToken = 'pk-guest-order-token-123';
  const sampleTokenHash = orderService.hashToken(sampleOrderToken);

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('1. Regional Pricing & Shipping-Inclusive Integrity', () => {
    it('PK market -> calculates PKR totals with shippingAmount=0 even when PKR shipping config is absent', async () => {
      vi.spyOn(SettingsService, 'getSettings').mockResolvedValue({
        shipping: {
          freeShippingThreshold: 250,
          standardShippingCost: 15,
        },
      });
      vi.spyOn(prisma.product, 'findUnique').mockResolvedValue({
        id: sampleProductId,
        sku: 'IDAHO-BLK',
        slug: 'idaho-jacket',
        name: 'Idaho Jacket',
        price: 650,
        salePrice: null,
        isPublished: true,
        isInStock: true,
        prices: [
          { regionCode: 'GLOBAL', currency: 'EUR', price: 650, salePrice: null, isActive: true },
          { regionCode: 'PK', currency: 'PKR', price: 120000, salePrice: null, isActive: true },
        ],
        images: [{ url: 'https://cdn.auraadorn.com/idaho.jpg' }],
        variants: [{ id: sampleVariantId, sku: 'IDAHO-48-BLK', size: '48 (EU M)', color: 'Obsidian Black', inStock: true }],
      });

      const totals = await orderService.calculateCheckoutTotals(
        [{ productId: sampleProductId, variantId: sampleVariantId, quantity: 1 }],
        'PK'
      );

      expect(totals.market).toBe('PK');
      expect(totals.currency).toBe('PKR');
      expect(totals.subtotal).toBe(120000);
      expect(totals.shippingAmount).toBe(0);
      expect(totals.totalAmount).toBe(120000);
    });

    it('rejects PK checkout when active PK regional price is missing, inactive, or zero (no EUR fallback)', async () => {
      vi.spyOn(SettingsService, 'getSettings').mockResolvedValue({
        shipping: {},
      });

      for (const badPrices of [
        [{ regionCode: 'GLOBAL', currency: 'EUR', price: 650, salePrice: null, isActive: true }],
        [
          { regionCode: 'GLOBAL', currency: 'EUR', price: 650, salePrice: null, isActive: true },
          { regionCode: 'PK', currency: 'PKR', price: 120000, salePrice: null, isActive: false },
        ],
        [
          { regionCode: 'GLOBAL', currency: 'EUR', price: 650, salePrice: null, isActive: true },
          { regionCode: 'PK', currency: 'PKR', price: 0, salePrice: null, isActive: true },
        ],
      ]) {
        vi.spyOn(prisma.product, 'findUnique').mockResolvedValue({
          id: sampleProductId,
          sku: 'IDAHO-BLK',
          slug: 'idaho-jacket',
          name: 'Idaho Jacket',
          price: 650,
          salePrice: null,
          isPublished: true,
          isInStock: true,
          prices: badPrices,
          images: [],
          variants: [{ id: sampleVariantId, sku: 'IDAHO-48-BLK', size: '48 (EU M)', color: 'Obsidian Black', inStock: true }],
        });

        await expect(
          orderService.calculateCheckoutTotals(
            [{ productId: sampleProductId, variantId: sampleVariantId, quantity: 1 }],
            'PK'
          )
        ).rejects.toMatchObject({
          statusCode: 400,
          errorCode: 'ERR_PKR_PRICE_NOT_CONFIGURED',
        });
      }
    });

    it('resolveShippingConfigForCurrency returns zero shipping for PKR and EUR without throwing', () => {
      expect(
        resolveShippingConfigForCurrency(
          { shipping: { freeShippingThreshold: 250, standardShippingCost: 15 } },
          'PKR'
        )
      ).toEqual({ shippingThreshold: 0, standardShippingCost: 0 });
      expect(resolveShippingConfigForCurrency({}, 'EUR')).toEqual({
        shippingThreshold: 0,
        standardShippingCost: 0,
      });
    });

    it('IT and GLOBAL markets follow shipping-inclusive EUR totals (shippingAmount=0)', async () => {
      vi.spyOn(SettingsService, 'getSettings').mockResolvedValue({
        shipping: { freeShippingThreshold: 250, standardShippingCost: 15 },
      });
      vi.spyOn(prisma.product, 'findUnique').mockResolvedValue({
        id: sampleProductId,
        sku: 'IDAHO-BLK',
        slug: 'idaho-jacket',
        name: 'Idaho Jacket',
        price: 200,
        salePrice: null,
        isPublished: true,
        isInStock: true,
        prices: [
          { regionCode: 'GLOBAL', currency: 'EUR', price: 200, salePrice: null, isActive: true },
          { regionCode: 'IT', currency: 'EUR', price: 210, salePrice: null, isActive: true },
        ],
        images: [],
        variants: [{ id: sampleVariantId, sku: 'IDAHO-48-BLK', size: '48 (EU M)', color: 'Obsidian Black', inStock: true }],
      });

      const itTotals = await orderService.calculateCheckoutTotals(
        [{ productId: sampleProductId, variantId: sampleVariantId, quantity: 1 }],
        'IT'
      );
      expect(itTotals.currency).toBe('EUR');
      expect(itTotals.subtotal).toBe(210);
      expect(itTotals.shippingAmount).toBe(0);
      expect(itTotals.totalAmount).toBe(210);

      const globalTotals = await orderService.calculateCheckoutTotals(
        [{ productId: sampleProductId, variantId: sampleVariantId, quantity: 1 }],
        'GLOBAL'
      );
      expect(globalTotals.currency).toBe('EUR');
      expect(globalTotals.subtotal).toBe(200);
      expect(globalTotals.shippingAmount).toBe(0);
      expect(globalTotals.totalAmount).toBe(200);
    });
  });

  describe('2. Minor-Unit Conversion & Currency-Aware Coupons', () => {
    it('converts PKR and EUR amounts into integer minor units accurately and rejects unsupported currencies', () => {
      expect(toStripeMinorUnits(149500, 'PKR')).toBe(14950000);
      expect(toStripeMinorUnits(12345.5, 'PKR')).toBe(1234550);
      expect(toStripeMinorUnits(349.99, 'EUR')).toBe(34999);
      expect(() => toStripeMinorUnits(100, 'USD')).toThrowError(
        expect.objectContaining({ errorCode: 'ERR_UNSUPPORTED_PAYMENT_CURRENCY' })
      );
    });

    it('creates PKR Stripe coupons and rejects an EUR coupon on PKR orders', async () => {
      const createMock = vi.fn().mockResolvedValue({ id: 'cpn_pk', currency: 'pkr', amount_off: 500000 });
      vi.spyOn(stripeService, 'getClient').mockReturnValue({
        coupons: { create: createMock, retrieve: vi.fn() },
      });

      const coupon = await stripeService.createOrRetrieveCoupon('cpn_pk', 500000, 'AA-PK-1', 'pkr');
      expect(coupon.currency).toBe('pkr');
      expect(createMock).toHaveBeenCalledWith(
        expect.objectContaining({ currency: 'pkr', amount_off: 500000 }),
        expect.any(Object)
      );

      // Existing EUR coupon must be rejected when validating for a PKR order
      vi.spyOn(stripeService, 'getClient').mockReturnValue({
        coupons: {
          create: vi.fn().mockRejectedValue({ code: 'resource_already_exists' }),
          retrieve: vi.fn().mockResolvedValue({
            id: 'cpn_pk',
            amount_off: 500000,
            currency: 'eur',
            duration: 'once',
            max_redemptions: 1,
            valid: true,
          }),
        },
      });

      await expect(
        stripeService.createOrRetrieveCoupon('cpn_pk', 500000, 'AA-PK-1', 'pkr')
      ).rejects.toMatchObject({ errorCode: 'ERR_COUPON_VALIDATION_FAILED' });
    });
  });

  describe('3. Stripe Checkout Session Creation (PKR vs EUR) & Inventory Holds', () => {
    it('creates PKR Checkout Session with currency=pkr, paisa amounts, PKR coupon, and card-only payment methods', async () => {
      let capturedPayload = null;
      let reservationExtended = false;

      vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
        const txMock = {
          $queryRaw: vi.fn().mockResolvedValue([
            {
              id: sampleOrderId,
              order_number: 'AA-20261203-PK01',
              customer_email: 'zain@example.pk',
              customer_name: 'Zain Ali',
              currency: 'PKR',
              subtotal: 150000,
              shipping_amount: 2500,
              tax_amount: 0,
              discount_amount: 10000,
              total_amount: 142500,
              order_status: 'PENDING',
              payment_status: 'PENDING',
              access_token_hash: sampleTokenHash,
              created_at: new Date(),
            },
          ]),
          payment: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({}),
            update: vi.fn().mockResolvedValue({}),
          },
          orderItem: {
            findMany: vi.fn().mockResolvedValue([
              {
                productName: 'Idaho Jacket',
                size: 'Medium',
                color: 'Black',
                sku: 'IDAHO-M-BLK',
                unitPrice: 150000,
                quantity: 1,
              },
            ]),
          },
          inventoryReservation: {
            updateMany: vi.fn().mockImplementation(() => {
              reservationExtended = true;
              return { count: 1 };
            }),
          },
        };
        return callback(txMock);
      });

      vi.spyOn(inventoryService, 'hasActiveReservation').mockResolvedValue(true);
      vi.spyOn(stripeService, 'createOrRetrieveCoupon').mockResolvedValue({ id: 'cpn_pk_1' });
      vi.spyOn(stripeService, 'createCheckoutSession').mockImplementation(async (payload) => {
        capturedPayload = payload;
        return { id: 'cs_test_pkr_1', url: 'https://checkout.stripe.com/c/pay/cs_test_pkr_1' };
      });
      vi.spyOn(prisma.payment, 'update').mockResolvedValue({});

      const result = await paymentService.createStripeCheckoutSession(sampleOrderId, sampleOrderToken);

      expect(result.sessionId).toBe('cs_test_pkr_1');
      expect(reservationExtended).toBe(true);
      expect(stripeService.createOrRetrieveCoupon).toHaveBeenCalledWith(
        expect.any(String),
        1000000,
        'AA-20261203-PK01',
        'pkr'
      );
      expect(capturedPayload.allowed_payment_method_types).toEqual(['card']);
      expect(capturedPayload.line_items[0].price_data.currency).toBe('pkr');
      expect(capturedPayload.line_items[0].price_data.unit_amount).toBe(15000000);
      expect(capturedPayload.shipping_options[0].shipping_rate_data.fixed_amount).toEqual({
        amount: 250000,
        currency: 'pkr',
      });
    });

    it('restores reservation if PKR Stripe session creation fails deterministically', async () => {
      vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
        const txMock = {
          $queryRaw: vi.fn().mockResolvedValue([
            {
              id: sampleOrderId,
              order_number: 'AA-20261203-PK02',
              customer_email: 'zain@example.pk',
              currency: 'PKR',
              subtotal: 120000,
              shipping_amount: 0,
              tax_amount: 0,
              discount_amount: 0,
              total_amount: 120000,
              order_status: 'PENDING',
              payment_status: 'PENDING',
              access_token_hash: sampleTokenHash,
              created_at: new Date(),
            },
          ]),
          payment: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({}) },
          orderItem: {
            findMany: vi.fn().mockResolvedValue([
              { productName: 'Idaho Jacket', size: 'Medium', color: 'Black', sku: 'IDAHO', unitPrice: 120000, quantity: 1 },
            ]),
          },
          inventoryReservation: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
        };
        return callback(txMock);
      });

      vi.spyOn(inventoryService, 'hasActiveReservation').mockResolvedValue(true);
      vi.spyOn(stripeService, 'createCheckoutSession').mockRejectedValue(new Error('Stripe invalid request'));
      const restoreSpy = vi.spyOn(paymentService, '_safeRestoreReservationAfterFailedAttempt').mockResolvedValue();
      vi.spyOn(prisma.payment, 'update').mockResolvedValue({});

      await expect(
        paymentService.createStripeCheckoutSession(sampleOrderId, sampleOrderToken)
      ).rejects.toThrow('Stripe invalid request');
      expect(restoreSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('4. PKR Webhook Validation, Idempotency & Lifecycle', () => {
    it('quarantines PKR webhook when Stripe currency mismatches (e.g. eur instead of pkr)', async () => {
      vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue({
        id: 'evt_pk_cur_mismatch',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_pk_1',
            client_reference_id: sampleOrderId,
            payment_status: 'paid',
            currency: 'eur',
            amount_total: 12000000,
            metadata: { orderId: sampleOrderId },
          },
        },
      });
      vi.spyOn(prisma.paymentWebhookEvent, 'findUnique').mockResolvedValue(null);
      vi.spyOn(prisma.paymentWebhookEvent, 'create').mockResolvedValue({ id: 'wh-1', processingStatus: 'PENDING' });
      const whUpdateSpy = vi.spyOn(prisma.paymentWebhookEvent, 'update').mockResolvedValue({});

      vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
        const txMock = {
          $queryRaw: vi.fn().mockResolvedValue([{ id: 'wh-1', processing_status: 'PENDING' }]),
          order: {
            findUnique: vi.fn().mockResolvedValue({
              id: sampleOrderId,
              currency: 'PKR',
              totalAmount: 120000,
              paymentStatus: 'PENDING',
              items: [],
            }),
          },
        };
        return callback(txMock);
      });

      const res = await paymentService.processStripeWebhookEvent(Buffer.from('{}'), 'sig');
      expect(res.status).toBe('quarantined');
      expect(whUpdateSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            processingStatus: 'FAILED',
            errorMessage: expect.stringContaining('QUARANTINE_CURRENCY_MISMATCH'),
          }),
        })
      );
    });

    it('quarantines PKR webhook when amount_total mismatches paisa total', async () => {
      vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue({
        id: 'evt_pk_amt_mismatch',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_pk_1',
            client_reference_id: sampleOrderId,
            payment_status: 'paid',
            currency: 'pkr',
            amount_total: 120000, // Missing *100 minor units!
            metadata: { orderId: sampleOrderId },
          },
        },
      });
      vi.spyOn(prisma.paymentWebhookEvent, 'findUnique').mockResolvedValue(null);
      vi.spyOn(prisma.paymentWebhookEvent, 'create').mockResolvedValue({ id: 'wh-2', processingStatus: 'PENDING' });
      const whUpdateSpy = vi.spyOn(prisma.paymentWebhookEvent, 'update').mockResolvedValue({});

      vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
        const txMock = {
          $queryRaw: vi.fn().mockResolvedValue([{ id: 'wh-2', processing_status: 'PENDING' }]),
          order: {
            findUnique: vi.fn().mockResolvedValue({
              id: sampleOrderId,
              currency: 'PKR',
              totalAmount: 120000,
              paymentStatus: 'PENDING',
              items: [],
            }),
          },
        };
        return callback(txMock);
      });

      const res = await paymentService.processStripeWebhookEvent(Buffer.from('{}'), 'sig');
      expect(res.status).toBe('quarantined');
      expect(whUpdateSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            errorMessage: expect.stringContaining('QUARANTINE_AMOUNT_MISMATCH'),
          }),
        })
      );
    });

    it('validates currency and amount on checkout.session.async_payment_succeeded and fulfills valid PKR payment', async () => {
      vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue({
        id: 'evt_pk_async_ok',
        type: 'checkout.session.async_payment_succeeded',
        data: {
          object: {
            id: 'cs_pk_async_1',
            client_reference_id: sampleOrderId,
            payment_intent: 'pi_pk_async_1',
            currency: 'pkr',
            amount_total: 12000000,
          },
        },
      });
      vi.spyOn(prisma.paymentWebhookEvent, 'findUnique').mockResolvedValue(null);
      vi.spyOn(prisma.paymentWebhookEvent, 'create').mockResolvedValue({ id: 'wh-3', processingStatus: 'PENDING' });
      const consumeSpy = vi.spyOn(inventoryService, 'consumeReservations').mockResolvedValue({ success: true });

      let updatedOrderStatus = null;
      vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
        const txMock = {
          $queryRaw: vi.fn().mockResolvedValue([{ id: 'wh-3', processing_status: 'PENDING' }]),
          order: {
            findUnique: vi.fn().mockResolvedValue({
              id: sampleOrderId,
              currency: 'PKR',
              totalAmount: 120000,
              paymentStatus: 'PENDING',
              orderStatus: 'PENDING',
              items: [],
            }),
            update: vi.fn().mockImplementation(({ data }) => {
              updatedOrderStatus = data.orderStatus;
              return {};
            }),
          },
          payment: {
            findFirst: vi.fn().mockResolvedValue({
              id: 'pay-pk-1',
              orderId: sampleOrderId,
              provider: 'STRIPE',
              providerOrderId: 'cs_pk_async_1',
              paymentStatus: 'PENDING',
            }),
            update: vi.fn().mockResolvedValue({}),
          },
          orderStatusHistory: { create: vi.fn().mockResolvedValue({}) },
          paymentWebhookEvent: { update: vi.fn().mockResolvedValue({}) },
        };
        return callback(txMock);
      });

      const res = await paymentService.processStripeWebhookEvent(Buffer.from('{}'), 'sig');
      expect(res.status).toBe('processed');
      expect(consumeSpy).toHaveBeenCalledTimes(1);
      expect(updatedOrderStatus).toBe('CONFIRMED');
    });

    it('returns already_processed idempotently on duplicate PKR webhook delivery', async () => {
      vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue({
        id: 'evt_pk_dup',
        type: 'checkout.session.completed',
        data: { object: { id: 'cs_pk_1' } },
      });
      vi.spyOn(prisma.paymentWebhookEvent, 'create').mockRejectedValue({ code: 'P2002' });
      vi.spyOn(prisma.paymentWebhookEvent, 'findUnique').mockResolvedValue({
        id: 'wh-dup',
        processingStatus: 'PROCESSED',
      });
      const consumeSpy = vi.spyOn(inventoryService, 'consumeReservations');

      const res = await paymentService.processStripeWebhookEvent(Buffer.from('{}'), 'sig');
      expect(res).toEqual({ status: 'already_processed', eventId: 'evt_pk_dup' });
      expect(consumeSpy).not.toHaveBeenCalled();
    });

    it('cancels PKR order and releases reservation on checkout.session.expired', async () => {
      vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue({
        id: 'evt_pk_exp',
        type: 'checkout.session.expired',
        data: {
          object: {
            id: 'cs_pk_exp_1',
            client_reference_id: sampleOrderId,
          },
        },
      });
      vi.spyOn(prisma.paymentWebhookEvent, 'findUnique').mockResolvedValue(null);
      vi.spyOn(prisma.paymentWebhookEvent, 'create').mockResolvedValue({ id: 'wh-4', processingStatus: 'PENDING' });
      const releaseSpy = vi.spyOn(inventoryService, 'releaseReservations').mockResolvedValue({ count: 1 });

      let cancelledOrder = false;
      vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
        const txMock = {
          $queryRaw: vi.fn().mockResolvedValue([{ id: 'wh-4', processing_status: 'PENDING' }]),
          order: {
            findUnique: vi.fn().mockResolvedValue({
              id: sampleOrderId,
              currency: 'PKR',
              paymentStatus: 'PENDING',
              orderStatus: 'PENDING',
            }),
            update: vi.fn().mockImplementation(({ data }) => {
              if (data.orderStatus === 'CANCELLED') cancelledOrder = true;
              return {};
            }),
          },
          payment: {
            findFirst: vi.fn().mockResolvedValue(null),
            findUnique: vi.fn().mockResolvedValue(null),
            update: vi.fn().mockResolvedValue({}),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
          },
          orderStatusHistory: { create: vi.fn().mockResolvedValue({}) },
          paymentWebhookEvent: { update: vi.fn().mockResolvedValue({}) },
        };
        return callback(txMock);
      });

      const res = await paymentService.processStripeWebhookEvent(Buffer.from('{}'), 'sig');
      expect(res.status).toBe('processed');
      expect(cancelledOrder).toBe(true);
      expect(releaseSpy).toHaveBeenCalledTimes(1);
    });
  });
});
