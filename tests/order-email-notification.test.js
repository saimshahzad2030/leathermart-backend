import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import app from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { EmailService } from '../src/services/email.service.js';
import { orderService } from '../src/services/order.service.js';
import { paymentService } from '../src/services/payment.service.js';
import { stripeService } from '../src/services/stripe.service.js';
import { inventoryService } from '../src/services/inventory.service.js';
import { env } from '../src/config/env.js';
import {
  generateSignedOrderStatusToken,
  verifySignedOrderStatusToken,
} from '../src/utils/orderLinkToken.js';

describe('AuraAdorn Customer Order Status Link Email Notification Suite', () => {
  const sampleOrderId = '11111111-2222-3333-4444-555555555555';
  const sampleOrderNumber = 'AA-20261130-37FF';
  const sampleCustomerEmail = 'lady.eleanor@auraadorn-client.com';
  const sampleCustomerName = 'Lady Eleanor Vance';
  const sampleRawToken = 'a1b2c3d4e5f678901234567890abcdef1234567890abcdef1234567890abcdef';
  const sampleTokenHash = orderService.hashToken(sampleRawToken);

  let mockResendClient;
  let mockHistoryDb = [];

  beforeEach(() => {
    vi.restoreAllMocks();
    EmailService.clearIdempotencyCache();
    mockHistoryDb = [];

    mockResendClient = {
      emails: {
        send: vi.fn().mockResolvedValue({
          data: { id: 'msg_resend_mock_test_123' },
          error: null,
        }),
      },
    };
    EmailService.setResendClient(mockResendClient);

    let txMutex = Promise.resolve();

    // Setup Prisma orderStatusHistory mocks for durable idempotency testing
    // Utilizes sequential execution queue to accurately mirror PostgreSQL SELECT FOR UPDATE row locking
    vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
      const runTx = async () => {
        const tx = {
          $queryRaw: vi.fn().mockResolvedValue([{ id: sampleOrderId }]),
          orderStatusHistory: {
            findFirst: vi.fn().mockImplementation(async ({ where }) => {
              return mockHistoryDb.find((item) => {
                if (item.orderId !== where.orderId) return false;
                if (where.changedBy && item.changedBy !== where.changedBy) return false;
                if (where.note?.contains && !item.note.includes(where.note.contains)) return false;
                return true;
              }) || null;
            }),
            create: vi.fn().mockImplementation(async ({ data }) => {
              const record = { id: `hist_${Date.now()}_${Math.random()}`, createdAt: new Date(), ...data };
              mockHistoryDb.push(record);
              return record;
            }),
            update: vi.fn().mockImplementation(async ({ where, data }) => {
              const idx = mockHistoryDb.findIndex((r) => r.id === where.id);
              if (idx >= 0) {
                mockHistoryDb[idx] = { ...mockHistoryDb[idx], ...data };
                return mockHistoryDb[idx];
              }
              return { id: where.id, ...data };
            }),
            delete: vi.fn().mockImplementation(async ({ where }) => {
              const idx = mockHistoryDb.findIndex((r) => r.id === where.id);
              if (idx >= 0) {
                const deleted = mockHistoryDb.splice(idx, 1);
                return deleted[0];
              }
              return { id: where.id };
            }),
          },
        };
        return await callback(tx);
      };

      const currentLock = txMutex;
      let releaseLock;
      txMutex = new Promise((resolve) => {
        releaseLock = resolve;
      });

      await currentLock;
      try {
        return await runTx();
      } finally {
        releaseLock();
      }
    });

    vi.spyOn(prisma.orderStatusHistory, 'update').mockImplementation(async ({ where, data }) => {
      const idx = mockHistoryDb.findIndex((r) => r.id === where.id);
      if (idx >= 0) {
        mockHistoryDb[idx] = { ...mockHistoryDb[idx], ...data };
        return mockHistoryDb[idx];
      }
      return { id: where.id, ...data };
    });

    vi.spyOn(prisma.orderStatusHistory, 'delete').mockImplementation(async ({ where }) => {
      const idx = mockHistoryDb.findIndex((r) => r.id === where.id);
      if (idx >= 0) {
        const deleted = mockHistoryDb.splice(idx, 1);
        return deleted[0];
      }
      return { id: where.id };
    });
  });

  afterEach(() => {
    EmailService.setResendClient(null);
    EmailService.clearIdempotencyCache();
    mockHistoryDb = [];
  });

  // Test 1: Email sent to the email address supplied during checkout
  it('1. sends notification to the exact email address supplied during checkout', async () => {
    const order = {
      id: sampleOrderId,
      orderNumber: sampleOrderNumber,
      customerEmail: sampleCustomerEmail,
      customerName: sampleCustomerName,
      paymentStatus: 'PENDING',
    };

    const result = await EmailService.sendOrderStatusLink({
      order,
      rawAccessToken: sampleRawToken,
      eventType: 'ORDER_CREATED',
    });

    expect(result.sent).toBe(true);
    expect(result.recipient).toBe(sampleCustomerEmail);
    expect(mockResendClient.emails.send).toHaveBeenCalledTimes(1);
    expect(mockResendClient.emails.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: [sampleCustomerEmail],
      }),
      expect.objectContaining({
        idempotencyKey: expect.any(String),
      })
    );
  });

  // Test 2: Correct order number in the email
  it('2. includes the correct order number in subject, HTML body, and plain-text content', async () => {
    const order = {
      id: sampleOrderId,
      orderNumber: sampleOrderNumber,
      customerEmail: sampleCustomerEmail,
      customerName: sampleCustomerName,
      paymentStatus: 'PENDING',
    };

    await EmailService.sendOrderStatusLink({
      order,
      rawAccessToken: sampleRawToken,
      eventType: 'ORDER_CREATED',
    });

    const sendPayload = mockResendClient.emails.send.mock.calls[0][0];
    expect(sendPayload.subject).toContain(sampleOrderNumber);
    expect(sendPayload.html).toContain(sampleOrderNumber);
    expect(sendPayload.text).toContain(sampleOrderNumber);
  });

  // Test 3: Correct storefront tracking URL
  it('3. generates the correct storefront tracking URL with frontend domain and order number', async () => {
    const order = {
      id: sampleOrderId,
      orderNumber: sampleOrderNumber,
      customerEmail: sampleCustomerEmail,
      customerName: sampleCustomerName,
      paymentStatus: 'PENDING',
    };

    const expectedUrl = `${env.FRONTEND_URL}/orders/${encodeURIComponent(sampleOrderNumber)}?token=${encodeURIComponent(sampleRawToken)}`;
    const result = await EmailService.sendOrderStatusLink({
      order,
      rawAccessToken: sampleRawToken,
      eventType: 'ORDER_CREATED',
    });

    expect(result.trackingUrl).toBe(expectedUrl);
    const sendPayload = mockResendClient.emails.send.mock.calls[0][0];
    expect(sendPayload.html).toContain(expectedUrl);
    expect(sendPayload.text).toContain(expectedUrl);
    expect(sendPayload.html).toContain('VIEW YOUR ORDER STATUS');
  });

  // Test 4: Guest customer tracking link works
  it('4. allows guest customer to lookup order status with raw access token from tracking link', async () => {
    vi.spyOn(prisma.order, 'findUnique').mockResolvedValue({
      id: sampleOrderId,
      orderNumber: sampleOrderNumber,
      customerName: sampleCustomerName,
      customerEmail: sampleCustomerEmail,
      orderStatus: 'PENDING',
      paymentStatus: 'PENDING',
      totalAmount: 980,
      currency: 'EUR',
      accessTokenHash: sampleTokenHash,
      items: [],
      payments: [],
      statusHistory: [],
      shippingAddress: { city: 'Milan', country: 'IT' },
    });

    const res = await request(app)
      .get(`/api/v1/orders/${sampleOrderNumber}/status?token=${sampleRawToken}`)
      .expect(200);

    expect(res.body.success).toBe(true);
    expect(res.body.data.orderNumber).toBe(sampleOrderNumber);
    expect(prisma.order.findUnique).toHaveBeenCalledWith({
      where: { orderNumber: sampleOrderNumber },
      include: expect.any(Object),
    });
  });

  // Test 5: Authenticated customer / header token flow works
  it('5. allows order status lookup via x-order-token header authorization', async () => {
    vi.spyOn(prisma.order, 'findUnique').mockResolvedValue({
      id: sampleOrderId,
      orderNumber: sampleOrderNumber,
      orderStatus: 'CONFIRMED',
      paymentStatus: 'PAID',
      totalAmount: 980,
      currency: 'EUR',
      accessTokenHash: sampleTokenHash,
      items: [],
      payments: [],
      statusHistory: [],
      shippingAddress: { city: 'Milan', country: 'IT' },
    });

    const res = await request(app)
      .get(`/api/v1/orders/${sampleOrderNumber}/status`)
      .set('x-order-token', sampleRawToken)
      .expect(200);

    expect(res.body.success).toBe(true);
    expect(res.body.data.orderStatus).toBe('CONFIRMED');
    expect(res.body.data.paymentStatus).toBe('PAID');
  });

  // Test 6: Email failure does not fail order creation
  it('6. order creation succeeds seamlessly even when the email service encounters an outage', async () => {
    mockResendClient.emails.send.mockRejectedValue(new Error('Resend 500 Internal Server Outage'));

    vi.spyOn(orderService, 'calculateCheckoutTotals').mockResolvedValue({
      market: 'GLOBAL',
      currency: 'EUR',
      subtotal: 980,
      shippingAmount: 0,
      taxAmount: 0,
      discountAmount: 0,
      totalAmount: 980,
      items: [{ productId: 'p-1', productName: 'Trench Coat', sku: 'TC-1', unitPrice: 980, totalPrice: 980, quantity: 1 }],
    });

    vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
      return {
        id: sampleOrderId,
        orderNumber: sampleOrderNumber,
        customerEmail: sampleCustomerEmail,
        customerName: sampleCustomerName,
        paymentStatus: 'PENDING',
        orderStatus: 'PENDING',
        totalAmount: 980,
        currency: 'EUR',
        items: [],
      };
    });

    const result = await orderService.createCheckoutOrder({
      customerEmail: sampleCustomerEmail,
      customerName: sampleCustomerName,
      items: [{ productId: 'p-1', quantity: 1 }],
    });

    expect(result.order).toBeDefined();
    expect(result.order.orderNumber).toBe(sampleOrderNumber);
    expect(result.rawAccessToken).toBeDefined();
  });

  // Test 7: Email failure does not cause Stripe webhook failure
  it('7. Stripe webhook returns HTTP 200 even when email dispatch fails', async () => {
    mockResendClient.emails.send.mockRejectedValue(new Error('Resend Network Timeout'));

    const mockEvent = {
      id: 'evt_stripe_test_email_fail',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_session_email_fail',
          payment_status: 'paid',
          payment_intent: 'pi_test_capture_123',
          currency: 'eur',
          amount_total: 98000,
          client_reference_id: sampleOrderId,
          metadata: {
            orderId: sampleOrderId,
            orderNumber: sampleOrderNumber,
          },
        },
      },
    };

    vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue(mockEvent);
    vi.spyOn(prisma.paymentWebhookEvent, 'create').mockResolvedValue({
      id: 'wh-record-1',
      providerEventId: mockEvent.id,
      eventType: mockEvent.type,
      processingStatus: 'PENDING',
    });

    vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
      const tx = {
        $queryRaw: vi.fn().mockResolvedValue([{ id: 'wh-record-1', processing_status: 'PENDING' }]),
        order: {
          findUnique: vi.fn().mockResolvedValue({
            id: sampleOrderId,
            orderNumber: sampleOrderNumber,
            customerEmail: sampleCustomerEmail,
            customerName: sampleCustomerName,
            totalAmount: 980,
            currency: 'EUR',
            orderStatus: 'PENDING',
            paymentStatus: 'PENDING',
            items: [],
          }),
          update: vi.fn().mockResolvedValue({}),
        },
        payment: {
          findFirst: vi.fn().mockResolvedValue(null),
          create: vi.fn().mockResolvedValue({}),
          upsert: vi.fn().mockResolvedValue({}),
        },
        orderStatusHistory: {
          create: vi.fn().mockResolvedValue({}),
        },
        paymentWebhookEvent: {
          update: vi.fn().mockResolvedValue({}),
        },
      };
      return await callback(tx);
    });

    vi.spyOn(inventoryService, 'consumeReservations').mockResolvedValue({ success: true, consumedCount: 1 });

    const webhookResult = await paymentService.processStripeWebhookEvent(
      Buffer.from(JSON.stringify(mockEvent)),
      'sig_mock'
    );

    expect(webhookResult.status).toBe('processed');
    expect(webhookResult.eventId).toBe(mockEvent.id);
  });

  // Test 8: Durable idempotency across separate service instances (Serverless cold start / restart)
  it('8. prevents duplicate emails across separate service instances using durable database records', async () => {
    const order = {
      id: sampleOrderId,
      orderNumber: sampleOrderNumber,
      customerEmail: sampleCustomerEmail,
      customerName: sampleCustomerName,
      paymentStatus: 'PAID',
    };

    // First instance dispatch
    const firstResult = await EmailService.sendOrderStatusLink({
      order,
      eventType: 'STRIPE_PAYMENT_SUCCESS',
    });
    expect(firstResult.sent).toBe(true);
    expect(mockResendClient.emails.send).toHaveBeenCalledTimes(1);

    // Simulate complete serverless container teardown: wipe in-memory cache
    EmailService.clearIdempotencyCache();

    // Second separate instance attempts to send the same notification
    const secondResult = await EmailService.sendOrderStatusLink({
      order,
      eventType: 'STRIPE_PAYMENT_SUCCESS',
    });

    // Durable check in database blocks duplicate delivery
    expect(secondResult.sent).toBe(false);
    expect(secondResult.skipped).toBe(true);
    expect(secondResult.reason).toBe('ALREADY_SENT');
    expect(mockResendClient.emails.send).toHaveBeenCalledTimes(1);
  });

  // Test 9: Concurrent notification attempts safely serialized
  it('9. handles concurrent notification attempts safely without double-sending', async () => {
    const order = {
      id: sampleOrderId,
      orderNumber: sampleOrderNumber,
      customerEmail: sampleCustomerEmail,
      customerName: sampleCustomerName,
      paymentStatus: 'PAID',
    };

    EmailService.clearIdempotencyCache();

    // Run two dispatches simultaneously
    const [result1, result2] = await Promise.all([
      EmailService.sendOrderStatusLink({ order, eventType: 'CONCURRENT_TEST' }),
      EmailService.sendOrderStatusLink({ order, eventType: 'CONCURRENT_TEST' }),
    ]);

    const sentCount = [result1, result2].filter((r) => r.sent).length;
    const skippedCount = [result1, result2].filter((r) => r.skipped).length;

    expect(sentCount).toBe(1);
    expect(skippedCount).toBe(1);
    expect(mockResendClient.emails.send).toHaveBeenCalledTimes(1);
  });

  // Test 10: Provider failure releases durable claim so future retries can succeed
  it('10. releases durable claim upon provider failure allowing subsequent webhook retries to succeed', async () => {
    const order = {
      id: sampleOrderId,
      orderNumber: sampleOrderNumber,
      customerEmail: sampleCustomerEmail,
      customerName: sampleCustomerName,
      paymentStatus: 'PAID',
    };

    // First attempt: Resend fails
    mockResendClient.emails.send.mockResolvedValueOnce({
      data: null,
      error: { message: 'Temporary rate limit', name: 'rate_limit_exceeded' },
    });

    const failResult = await EmailService.sendOrderStatusLink({
      order,
      eventType: 'RETRYABLE_TEST',
    });
    expect(failResult.sent).toBe(false);

    // Wipe memory cache to simulate next webhook retry arriving at new container
    EmailService.clearIdempotencyCache();

    // Second attempt: Resend is healthy now
    mockResendClient.emails.send.mockResolvedValueOnce({
      data: { id: 'msg_retry_success_456' },
      error: null,
    });

    const retryResult = await EmailService.sendOrderStatusLink({
      order,
      eventType: 'RETRYABLE_TEST',
    });
    expect(retryResult.sent).toBe(true);
    expect(retryResult.id).toBe('msg_retry_success_456');
  });

  // Test 11: Correct pending vs. paid email content
  it('11. verifies accurate messaging: pending orders do not falsely claim payment confirmation', async () => {
    const pendingOrder = {
      id: 'ord-pending-1',
      orderNumber: 'AA-PENDING-001',
      customerEmail: sampleCustomerEmail,
      paymentStatus: 'PENDING',
    };

    await EmailService.sendOrderStatusLink({
      order: pendingOrder,
      eventType: 'PENDING_CONTENT_CHECK',
    });

    const pendingPayload = mockResendClient.emails.send.mock.calls[0][0];
    expect(pendingPayload.html).toContain('awaiting payment confirmation');
    expect(pendingPayload.html).not.toContain('payment has been received and verified');

    const paidOrder = {
      id: 'ord-paid-1',
      orderNumber: 'AA-PAID-001',
      customerEmail: sampleCustomerEmail,
      paymentStatus: 'PAID',
    };

    await EmailService.sendOrderStatusLink({
      order: paidOrder,
      eventType: 'PAID_CONTENT_CHECK',
    });

    const paidPayload = mockResendClient.emails.send.mock.calls[1][0];
    expect(paidPayload.html).toContain('payment has been received and verified');
  });

  // Test 12: Invalid or missing customer email is handled safely
  it('12. handles missing or malformed customer email gracefully without throwing errors', async () => {
    const badEmails = ['', null, undefined, 'not-an-email', 'missing@domain', '@missinguser.com'];

    for (const badEmail of badEmails) {
      const order = {
        id: sampleOrderId,
        orderNumber: sampleOrderNumber,
        customerEmail: badEmail,
        customerName: sampleCustomerName,
        paymentStatus: 'PENDING',
      };

      const result = await EmailService.sendOrderStatusLink({
        order,
        eventType: 'TEST_BAD_EMAIL',
      });

      expect(result.sent).toBe(false);
      expect(result.reason).toBe('INVALID_OR_MISSING_EMAIL');
    }

    expect(mockResendClient.emails.send).not.toHaveBeenCalled();
  });

  // Test 13: Email templates contain no sensitive payment information
  it('13. verifies that email templates contain no sensitive payment card details or private keys', async () => {
    const order = {
      id: sampleOrderId,
      orderNumber: sampleOrderNumber,
      customerEmail: sampleCustomerEmail,
      customerName: sampleCustomerName,
      paymentStatus: 'PAID',
    };

    await EmailService.sendOrderStatusLink({
      order,
      rawAccessToken: sampleRawToken,
      eventType: 'SECURITY_AUDIT',
    });

    const sendPayload = mockResendClient.emails.send.mock.calls[0][0];
    const combined = `${sendPayload.html} ${sendPayload.text}`;

    expect(combined).not.toContain('cvv');
    expect(combined).not.toContain('cvc');
    expect(combined).not.toContain('card_number');
    expect(combined).not.toContain('sk_live');
    expect(combined).not.toContain('sk_test');
    expect(combined).not.toContain('re_');
    expect(combined).not.toContain(sampleOrderId);
  });

  // Test 14: Verifies removal of outdated legacy branding (Milano, Atelier, Valenti)
  it('14. verifies complete removal of outdated legacy branding (Milano, Atelier, Valenti)', async () => {
    const order = {
      id: sampleOrderId,
      orderNumber: sampleOrderNumber,
      customerEmail: sampleCustomerEmail,
      customerName: sampleCustomerName,
      paymentStatus: 'PAID',
    };

    await EmailService.sendOrderStatusLink({
      order,
      rawAccessToken: sampleRawToken,
      eventType: 'BRANDING_CHECK',
    });

    const sendPayload = mockResendClient.emails.send.mock.calls[0][0];
    const combined = `${sendPayload.html} ${sendPayload.text} ${sendPayload.from}`;

    expect(combined).not.toContain('Valenti');
    expect(combined).not.toContain('Milano');
    expect(combined).not.toContain('Atelier');
    expect(combined).toContain('AuraAdorn');
  });

  // Test 15: Verifies automatic recovery of stale/crashed claims (crash before DELIVERED)
  it('15. safely recovers stale/crashed notification claims older than 15 minutes without getting permanently stuck', async () => {
    const order = {
      id: sampleOrderId,
      orderNumber: sampleOrderNumber,
      customerEmail: sampleCustomerEmail,
      customerName: sampleCustomerName,
      paymentStatus: 'PAID',
    };

    // Simulate an abandoned claim from a crashed serverless container 20 minutes ago
    const staleTime = new Date(Date.now() - 20 * 60 * 1000);
    mockHistoryDb.push({
      id: 'hist_stale_crashed_1',
      orderId: sampleOrderId,
      previousStatus: 'PAID',
      newStatus: 'PAID',
      changedBy: 'email_service',
      note: '[EMAIL_RECORD:CRASH_RECOVERY_TEST:CLAIMED] Notification delivery in progress.',
      createdAt: staleTime,
    });

    // A subsequent webhook retry arrives
    const recoveryResult = await EmailService.sendOrderStatusLink({
      order,
      eventType: 'CRASH_RECOVERY_TEST',
    });

    expect(recoveryResult.sent).toBe(true);
    expect(mockResendClient.emails.send).toHaveBeenCalledTimes(1);

    // Verify the stale claim was replaced by a DELIVERED record
    const deliveredRecord = mockHistoryDb.find(
      (h) => h.note && h.note.includes('[EMAIL_RECORD:CRASH_RECOVERY_TEST:DELIVERED]')
    );
    expect(deliveredRecord).toBeDefined();
    expect(deliveredRecord.note).toContain('msg_resend_mock_test_123');
  });

  // Test 15b: A fresh in-flight claim must NOT be recovered (prevents concurrent duplicate sends)
  it('15b. does not take over a recent in-flight claim held by another live invocation', async () => {
    const order = {
      id: sampleOrderId,
      orderNumber: sampleOrderNumber,
      customerEmail: sampleCustomerEmail,
      customerName: sampleCustomerName,
      paymentStatus: 'PAID',
    };

    mockHistoryDb.push({
      id: 'hist_inflight_1',
      orderId: sampleOrderId,
      previousStatus: 'PAID',
      newStatus: 'PAID',
      changedBy: 'email_service',
      note: '[EMAIL_RECORD:INFLIGHT_TEST:CLAIMED] Notification delivery in progress.',
      createdAt: new Date(Date.now() - 60 * 1000),
    });

    const result = await EmailService.sendOrderStatusLink({ order, eventType: 'INFLIGHT_TEST' });

    expect(result.sent).toBe(false);
    expect(result.skipped).toBe(true);
    expect(mockResendClient.emails.send).not.toHaveBeenCalled();
    expect(mockHistoryDb.find((h) => h.id === 'hist_inflight_1')).toBeDefined();
  });

  // Test 16: Verifies Resend idempotency key and tracking headers are provided
  it('16. provides Resend API idempotencyKey and X-Entity-Ref-ID header to guarantee provider-level deduplication', async () => {
    const order = {
      id: sampleOrderId,
      orderNumber: sampleOrderNumber,
      customerEmail: sampleCustomerEmail,
      customerName: sampleCustomerName,
      paymentStatus: 'PAID',
    };

    await EmailService.sendOrderStatusLink({
      order,
      rawAccessToken: sampleRawToken,
      eventType: 'IDEMPOTENCY_KEY_TEST',
    });

    const [sendPayload, requestOptions] = mockResendClient.emails.send.mock.calls[0];

    const expectedKey = `auraadorn-${sampleOrderId}-idempotency_key_test`;
    expect(requestOptions).toBeDefined();
    expect(requestOptions.idempotencyKey).toBe(expectedKey);
    expect(sendPayload.headers).toBeDefined();
    expect(sendPayload.headers['X-Entity-Ref-ID']).toBe(expectedKey);
  });

  // Test 17: Full order confirmation email includes persisted items, variants, prices, totals, date, and statuses
  it('17. renders complete persisted order confirmation details (items, variants, prices, totals, date, statuses, CTA)', async () => {
    const fullOrder = {
      id: sampleOrderId,
      orderNumber: sampleOrderNumber,
      customerEmail: sampleCustomerEmail,
      customerName: sampleCustomerName,
      orderStatus: 'PENDING',
      paymentStatus: 'PENDING',
      currency: 'EUR',
      subtotal: 980,
      shippingAmount: 20,
      discountAmount: 50,
      taxAmount: 19,
      totalAmount: 969,
      createdAt: '2026-12-01T10:00:00.000Z',
      items: [
        {
          id: 'item-1',
          productName: 'Classic Lambskin Bomber',
          sku: 'AA-BMB-BLK-M',
          size: 'M',
          color: 'Obsidian Black',
          quantity: 2,
          unitPrice: 490,
          totalPrice: 980,
        },
      ],
    };

    const result = await EmailService.sendOrderStatusLink({
      order: fullOrder,
      rawAccessToken: sampleRawToken,
      eventType: 'ORDER_CREATED',
    });

    expect(result.sent).toBe(true);
    const sendPayload = mockResendClient.emails.send.mock.calls[0][0];

    expect(sendPayload.subject).toContain('Order Confirmation');
    expect(sendPayload.html).toContain('Thank You for Your Order!');
    expect(sendPayload.html).toContain(sampleCustomerName);
    expect(sendPayload.html).toContain(sampleOrderNumber);
    expect(sendPayload.html).toContain('December 1, 2026');
    expect(sendPayload.html).toContain('Classic Lambskin Bomber');
    expect(sendPayload.html).toContain('Size: M');
    expect(sendPayload.html).toContain('Color: Obsidian Black');
    expect(sendPayload.html).toContain('SKU: AA-BMB-BLK-M');
    expect(sendPayload.html).toContain('€490.00');
    expect(sendPayload.html).toContain('€980.00');
    expect(sendPayload.html).toContain('€20.00');
    expect(sendPayload.html).toContain('-€50.00');
    expect(sendPayload.html).toContain('€19.00');
    expect(sendPayload.html).toContain('€969.00');
    expect(sendPayload.html).toContain('EUR');
    expect(sendPayload.html).toContain('PENDING');
    expect(sendPayload.html).toContain('VIEW YOUR ORDER STATUS');
    expect(sendPayload.html).not.toContain('Your payment has been received and verified');

    expect(sendPayload.text).toContain('Thank You for Your Order!');
    expect(sendPayload.text).toContain('Classic Lambskin Bomber');
    expect(sendPayload.text).toContain('Order Total (EUR): €969.00');
    expect(sendPayload.text).toContain('VIEW YOUR ORDER STATUS');
  });

  // Test 18: Verified Stripe async_payment_succeeded webhook triggers payment confirmation email
  it('18. sends payment confirmation email after verified checkout.session.async_payment_succeeded webhook', async () => {
    const mockEvent = {
      id: 'evt_test_async_success_1',
      type: 'checkout.session.async_payment_succeeded',
      data: {
        object: {
          id: 'cs_test_async_1',
          client_reference_id: sampleOrderId,
          payment_intent: 'pi_test_async_1',
          currency: 'eur',
          amount_total: 98000,
          metadata: { orderId: sampleOrderId },
        },
      },
    };

    vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue(mockEvent);
    vi.spyOn(prisma.paymentWebhookEvent, 'create').mockResolvedValue({
      id: 'wh_async_1',
      provider: 'STRIPE',
      providerEventId: mockEvent.id,
      processingStatus: 'PENDING',
    });
    vi.spyOn(prisma.paymentWebhookEvent, 'update').mockResolvedValue({});

    const sendPaymentSpy = vi.spyOn(EmailService, 'sendPaymentNotification').mockResolvedValue({ sent: true });

    vi.spyOn(prisma, '$transaction').mockImplementationOnce(async (callback) => {
      const tx = {
        $queryRaw: vi.fn().mockResolvedValue([{ id: 'wh_async_1', processing_status: 'PENDING' }]),
        order: {
          findUnique: vi.fn().mockResolvedValue({
            id: sampleOrderId,
            orderNumber: sampleOrderNumber,
            customerEmail: sampleCustomerEmail,
            customerName: sampleCustomerName,
            orderStatus: 'PENDING',
            paymentStatus: 'PENDING',
            totalAmount: 980,
            currency: 'EUR',
            items: [{ id: 'item-1', productName: 'Leather Trench', quantity: 1, unitPrice: 980, totalPrice: 980 }],
          }),
          update: vi.fn().mockResolvedValue({}),
        },
        payment: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'pay_async_1',
            orderId: sampleOrderId,
            provider: 'STRIPE',
            providerOrderId: 'cs_test_async_1',
            paymentStatus: 'PENDING',
          }),
          update: vi.fn().mockResolvedValue({}),
        },
        orderStatusHistory: { create: vi.fn().mockResolvedValue({}) },
        paymentWebhookEvent: { update: vi.fn().mockResolvedValue({}) },
      };
      return await callback(tx);
    });

    vi.spyOn(inventoryService, 'consumeReservations').mockResolvedValue({ success: true, consumedCount: 1 });

    const webhookResult = await paymentService.processStripeWebhookEvent(
      Buffer.from(JSON.stringify(mockEvent)),
      'sig_mock'
    );

    expect(webhookResult.status).toBe('processed');
    expect(sendPaymentSpy).toHaveBeenCalledTimes(1);
    expect(sendPaymentSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        orderNumber: sampleOrderNumber,
        paymentStatus: 'PAID',
        orderStatus: 'CONFIRMED',
      }),
      'STRIPE_PAYMENT_SUCCESS'
    );
  });

  // Test 19: Verified Stripe async_payment_failed webhook triggers payment failure email
  it('19. sends payment failure notification after verified checkout.session.async_payment_failed webhook', async () => {
    const mockEvent = {
      id: 'evt_test_async_fail_1',
      type: 'checkout.session.async_payment_failed',
      data: {
        object: {
          id: 'cs_test_async_fail_1',
          client_reference_id: sampleOrderId,
          metadata: { orderId: sampleOrderId },
        },
      },
    };

    vi.spyOn(stripeService, 'constructWebhookEvent').mockReturnValue(mockEvent);
    vi.spyOn(prisma.paymentWebhookEvent, 'create').mockResolvedValue({
      id: 'wh_async_fail_1',
      provider: 'STRIPE',
      providerEventId: mockEvent.id,
      processingStatus: 'PENDING',
    });
    vi.spyOn(prisma.paymentWebhookEvent, 'update').mockResolvedValue({});

    const sendFailureSpy = vi.spyOn(EmailService, 'sendPaymentFailureNotification').mockResolvedValue({ sent: true });

    vi.spyOn(prisma, '$transaction').mockImplementationOnce(async (callback) => {
      const tx = {
        $queryRaw: vi.fn().mockResolvedValue([{ id: 'wh_async_fail_1', processing_status: 'PENDING' }]),
        order: {
          findUnique: vi.fn().mockResolvedValue({
            id: sampleOrderId,
            orderNumber: sampleOrderNumber,
            customerEmail: sampleCustomerEmail,
            customerName: sampleCustomerName,
            orderStatus: 'PENDING',
            paymentStatus: 'PENDING',
            totalAmount: 980,
            currency: 'EUR',
          }),
          update: vi.fn().mockResolvedValue({}),
        },
        payment: {
          findFirst: vi
            .fn()
            .mockResolvedValueOnce({
              id: 'pay_async_fail_1',
              orderId: sampleOrderId,
              provider: 'STRIPE',
              providerOrderId: 'cs_test_async_fail_1',
              paymentStatus: 'PENDING',
            })
            .mockResolvedValueOnce(null),
          update: vi.fn().mockResolvedValue({}),
        },
        orderStatusHistory: { create: vi.fn().mockResolvedValue({}) },
        paymentWebhookEvent: { update: vi.fn().mockResolvedValue({}) },
      };
      return await callback(tx);
    });

    vi.spyOn(inventoryService, 'releaseReservations').mockResolvedValue({ releasedCount: 1 });

    const webhookResult = await paymentService.processStripeWebhookEvent(
      Buffer.from(JSON.stringify(mockEvent)),
      'sig_mock'
    );

    expect(webhookResult.status).toBe('processed');
    expect(sendFailureSpy).toHaveBeenCalledTimes(1);
    expect(sendFailureSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        orderNumber: sampleOrderNumber,
        paymentStatus: 'FAILED',
        orderStatus: 'CANCELLED',
      }),
      'STRIPE_PAYMENT_FAILED'
    );
  });

  // Test 20: Payment failure email template renders accurate failure messaging and tracking button
  it('20. renders payment failure email with FAILED status, amount, and VIEW YOUR ORDER STATUS button', async () => {
    const failedOrder = {
      id: sampleOrderId,
      orderNumber: sampleOrderNumber,
      customerEmail: sampleCustomerEmail,
      customerName: sampleCustomerName,
      orderStatus: 'CANCELLED',
      paymentStatus: 'FAILED',
      currency: 'EUR',
      totalAmount: 980,
    };

    const result = await EmailService.sendPaymentFailureNotification(failedOrder, 'STRIPE_PAYMENT_FAILED');
    expect(result.sent).toBe(true);

    const sendPayload = mockResendClient.emails.send.mock.calls[0][0];
    expect(sendPayload.subject).toContain('Payment Failed');
    expect(sendPayload.html).toContain('Payment Could Not Be Completed');
    expect(sendPayload.html).toContain('FAILED');
    expect(sendPayload.html).toContain('€980.00');
    expect(sendPayload.html).toContain('VIEW YOUR ORDER STATUS');
    expect(sendPayload.html).not.toContain('Your payment has been received and verified');
  });

  // Test 21: Payment emails without rawAccessToken include an expiring signed token that authorizes guest lookup
  it('21. embeds an expiring signed token in payment emails that authorizes GET /orders/:orderNumber/status on any device', async () => {
    const persistedOrder = {
      id: sampleOrderId,
      orderNumber: sampleOrderNumber,
      customerEmail: sampleCustomerEmail,
      customerName: sampleCustomerName,
      orderStatus: 'CONFIRMED',
      paymentStatus: 'PAID',
      currency: 'EUR',
      totalAmount: 980,
      accessTokenHash: sampleTokenHash,
      createdAt: new Date().toISOString(),
      items: [],
      payments: [],
      statusHistory: [],
      shippingAddress: { city: 'Milan', country: 'IT' },
    };

    const emailResult = await EmailService.sendPaymentNotification(persistedOrder, 'STRIPE_PAYMENT_SUCCESS');
    expect(emailResult.sent).toBe(true);
    expect(emailResult.trackingUrl).toContain(`/orders/${sampleOrderNumber}?token=`);

    const parsedUrl = new URL(emailResult.trackingUrl);
    const signedToken = parsedUrl.searchParams.get('token');
    expect(signedToken).toBeTruthy();
    expect(signedToken.split('.').length).toBe(3);

    vi.spyOn(prisma.order, 'findUnique').mockResolvedValue(persistedOrder);

    const res = await request(app)
      .get(`/api/v1/orders/${sampleOrderNumber}/status`)
      .query({ token: signedToken });

    expect(res.status).toBe(200);
    expect(res.body.data.orderNumber).toBe(sampleOrderNumber);
    expect(res.body.data.paymentStatus).toBe('PAID');
    expect(res.body.data.accessTokenHash).toBeUndefined();
  });

  // Test 22: Signed order-status link token prevents cross-order access and rejects expired tokens
  it('22. rejects signed order-status tokens for other orders and rejects expired signed tokens', async () => {
    const orderA = {
      id: sampleOrderId,
      orderNumber: sampleOrderNumber,
      accessTokenHash: sampleTokenHash,
      createdAt: new Date().toISOString(),
    };
    const orderB = {
      id: '99999999-8888-7777-6666-555555555555',
      orderNumber: 'AA-20261201-BBBB',
      accessTokenHash: orderService.hashToken('different-raw-token-for-order-b'),
      createdAt: new Date().toISOString(),
    };

    const tokenForA = generateSignedOrderStatusToken(orderA);
    expect(verifySignedOrderStatusToken(tokenForA, orderA)).toBe(true);
    expect(verifySignedOrderStatusToken(tokenForA, orderB)).toBe(false);

    vi.spyOn(prisma.order, 'findUnique').mockResolvedValue(orderB);
    const crossRes = await request(app)
      .get(`/api/v1/orders/${orderB.orderNumber}/status`)
      .query({ token: tokenForA });
    expect(crossRes.status).toBe(404);

    // Expired token (created 40 days ago with 30-day TTL)
    const oldOrder = {
      ...orderA,
      createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString(),
    };
    const expiredToken = generateSignedOrderStatusToken(oldOrder);
    expect(verifySignedOrderStatusToken(expiredToken, oldOrder)).toBe(false);

    vi.spyOn(prisma.order, 'findUnique').mockResolvedValue(oldOrder);
    const expiredRes = await request(app)
      .get(`/api/v1/orders/${oldOrder.orderNumber}/status`)
      .query({ token: expiredToken });
    expect(expiredRes.status).toBe(404);
  });

  // Test 23: Signed link token is deterministic across retries and default support email uses concierge@auraadorn.com
  it('23. generates deterministic signed link tokens for retries and uses concierge@auraadorn.com default support email', async () => {
    const order = {
      id: sampleOrderId,
      orderNumber: sampleOrderNumber,
      customerEmail: sampleCustomerEmail,
      customerName: sampleCustomerName,
      orderStatus: 'CONFIRMED',
      paymentStatus: 'PAID',
      currency: 'EUR',
      totalAmount: 980,
      accessTokenHash: sampleTokenHash,
      createdAt: '2026-12-01T10:00:00.000Z',
    };

    const t1 = generateSignedOrderStatusToken(order);
    const t2 = generateSignedOrderStatusToken(order);
    expect(t1).toBe(t2);

    await EmailService.sendPaymentNotification(order, 'STRIPE_PAYMENT_SUCCESS');
    const sendPayload = mockResendClient.emails.send.mock.calls[0][0];
    expect(sendPayload.html).toContain(env.SUPPORT_EMAIL);
    expect(env.SUPPORT_EMAIL).toBe('concierge@auraadorn.com');
  });
});
