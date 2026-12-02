import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import crypto from 'crypto';
import { assertApprovedLocalTestDatabase } from './guards/test-database-guard.js';
import { prisma } from '../src/lib/prisma.js';
import { env } from '../src/config/env.js';
import { stripeService } from '../src/services/stripe.service.js';
import { paymentService } from '../src/services/payment.service.js';

describe('Real Stripe Test-Mode & Isolated Local PostgreSQL Integration Suite', () => {
  const runId = crypto.randomUUID().slice(0, 8);
  const createdOrderIds = [];
  const createdCategoryIds = [];
  const createdProductIds = [];
  const createdVariantIds = [];
  const createdWebhookEventIds = [];
  const createdStripeSessionIds = [];

  let beforeAllPassed = false;
  let hasTestFailures = false;
  const dbCleanupErrors = [];
  const stripeSessionCleanupErrors = [];

  // Helper to hash order access token identically to auth middleware
  function hashAccessToken(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  // Helper to create and track Stripe Checkout Sessions for teardown expiration
  async function createAndTrackSession(orderId, rawToken) {
    const result = await paymentService.createStripeCheckoutSession(orderId, rawToken);
    if (result?.sessionId && !createdStripeSessionIds.includes(result.sessionId)) {
      createdStripeSessionIds.push(result.sessionId);
    }
    return result;
  }

  // Helper to track exact webhook event IDs for teardown deletion
  function trackWebhookEvent(payload) {
    if (payload?.id && !createdWebhookEventIds.includes(payload.id)) {
      createdWebhookEventIds.push(payload.id);
    }
    return payload;
  }

  beforeAll(async () => {
    // 1. Mandatory Local Test Database Preflight Guard
    assertApprovedLocalTestDatabase();

    // 2. Positively verify database identity via direct query
    const dbIdentity = await prisma.$queryRaw`
      SELECT current_database() as db_name, current_user as user_name
    `;
    expect(dbIdentity[0].db_name).toBe('leathermart_test');

    // 3. Verify Stripe test credentials without printing secret values
    expect(env.STRIPE_SECRET_KEY).toBeDefined();
    expect(typeof env.STRIPE_SECRET_KEY).toBe('string');
    expect(env.STRIPE_SECRET_KEY.startsWith('sk_test_')).toBe(true);

    expect(env.STRIPE_WEBHOOK_SECRET).toBeDefined();
    expect(typeof env.STRIPE_WEBHOOK_SECRET).toBe('string');
    expect(env.STRIPE_WEBHOOK_SECRET.startsWith('whsec_')).toBe(true);

    // 4. Temporarily enable Stripe in this local test process
    process.env.STRIPE_ENABLED = 'true';
    env.STRIPE_ENABLED = true;

    // 5. Mark initialization & preflight as fully passed
    beforeAllPassed = true;
  });

  afterEach((ctx) => {
    if (ctx.task.result?.state === 'fail') {
      hasTestFailures = true;
    }
  });

  afterAll(async () => {
    // 1. External Stripe Checkout Session Expiration
    let stripeSessionsExpired = 0;
    if (createdStripeSessionIds.length > 0) {
      try {
        const stripeClient = stripeService.getClient();
        for (const sessionId of createdStripeSessionIds) {
          try {
            const session = await stripeClient.checkout.sessions.retrieve(sessionId);
            if (session && session.status === 'open') {
              await stripeClient.checkout.sessions.expire(sessionId);
              stripeSessionsExpired++;
            }
          } catch (sessionErr) {
            stripeSessionCleanupErrors.push({
              sessionId,
              error: sessionErr.message,
            });
            console.error(`[CLEANUP ERROR] Failed to expire Stripe Checkout Session ${sessionId}: ${sessionErr.message}`);
          }
        }
      } catch (clientErr) {
        stripeSessionCleanupErrors.push({
          sessionId: 'CLIENT_INIT',
          error: clientErr.message,
        });
        console.error(`[CLEANUP ERROR] Stripe client initialization failed during session expiration: ${clientErr.message}`);
      }
    }

    // 2. Exact Database Record Cleanup in strict foreign-key order
    let dbRecordsDeleted = 0;
    try {
      if (createdOrderIds.length > 0) {
        try {
          const res = await prisma.orderStatusHistory.deleteMany({
            where: { orderId: { in: createdOrderIds } },
          });
          dbRecordsDeleted += res.count;
        } catch (err) {
          dbCleanupErrors.push({ table: 'order_status_history', error: err.message });
          console.error(`[CLEANUP ERROR] Failed to delete order_status_history: ${err.message}`);
        }
      }

      const webhookConditions = [];
      if (createdWebhookEventIds.length > 0) {
        webhookConditions.push({ providerEventId: { in: createdWebhookEventIds } });
      }
      if (createdOrderIds.length > 0) {
        webhookConditions.push({ payment: { orderId: { in: createdOrderIds } } });
      }

      if (webhookConditions.length > 0) {
        try {
          const res = await prisma.paymentWebhookEvent.deleteMany({
            where: { OR: webhookConditions },
          });
          dbRecordsDeleted += res.count;
        } catch (err) {
          dbCleanupErrors.push({ table: 'payment_webhook_events', error: err.message });
          console.error(`[CLEANUP ERROR] Failed to delete payment_webhook_events: ${err.message}`);
        }
      }

      if (createdOrderIds.length > 0) {
        try {
          const res = await prisma.payment.deleteMany({ where: { orderId: { in: createdOrderIds } } });
          dbRecordsDeleted += res.count;
        } catch (err) {
          dbCleanupErrors.push({ table: 'payments', error: err.message });
          console.error(`[CLEANUP ERROR] Failed to delete payments: ${err.message}`);
        }

        try {
          const res = await prisma.inventoryReservation.deleteMany({ where: { orderId: { in: createdOrderIds } } });
          dbRecordsDeleted += res.count;
        } catch (err) {
          dbCleanupErrors.push({ table: 'inventory_reservations', error: err.message });
          console.error(`[CLEANUP ERROR] Failed to delete inventory_reservations: ${err.message}`);
        }

        try {
          const res = await prisma.orderItem.deleteMany({ where: { orderId: { in: createdOrderIds } } });
          dbRecordsDeleted += res.count;
        } catch (err) {
          dbCleanupErrors.push({ table: 'order_items', error: err.message });
          console.error(`[CLEANUP ERROR] Failed to delete order_items: ${err.message}`);
        }

        try {
          const res = await prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
          dbRecordsDeleted += res.count;
        } catch (err) {
          dbCleanupErrors.push({ table: 'orders', error: err.message });
          console.error(`[CLEANUP ERROR] Failed to delete orders: ${err.message}`);
        }
      }

      if (createdVariantIds.length > 0) {
        try {
          const res = await prisma.productVariant.deleteMany({ where: { id: { in: createdVariantIds } } });
          dbRecordsDeleted += res.count;
        } catch (err) {
          dbCleanupErrors.push({ table: 'product_variants', error: err.message });
          console.error(`[CLEANUP ERROR] Failed to delete product_variants: ${err.message}`);
        }
      }

      if (createdProductIds.length > 0) {
        try {
          const res = await prisma.product.deleteMany({ where: { id: { in: createdProductIds } } });
          dbRecordsDeleted += res.count;
        } catch (err) {
          dbCleanupErrors.push({ table: 'products', error: err.message });
          console.error(`[CLEANUP ERROR] Failed to delete products: ${err.message}`);
        }
      }

      if (createdCategoryIds.length > 0) {
        try {
          const res = await prisma.category.deleteMany({ where: { id: { in: createdCategoryIds } } });
          dbRecordsDeleted += res.count;
        } catch (err) {
          dbCleanupErrors.push({ table: 'categories', error: err.message });
          console.error(`[CLEANUP ERROR] Failed to delete categories: ${err.message}`);
        }
      }
    } finally {
      await prisma.$disconnect();
    }

    // 3. Final Teardown Cleanup Summary
    const dbSuccess = dbCleanupErrors.length === 0;
    const stripeSuccess = stripeSessionCleanupErrors.length === 0;
    const suiteFailed = !beforeAllPassed || hasTestFailures;
    const overallSuccess = !suiteFailed && dbSuccess && stripeSuccess;

    console.log('\n=================== TEARDOWN CLEANUP SUMMARY ===================');
    console.log(`[1] Local Database Cleanup: ${dbSuccess ? 'SUCCESS' : 'FAILED'}`);
    if (!dbSuccess) {
      console.log(`    - Failed operations (${dbCleanupErrors.length}):`);
      dbCleanupErrors.forEach((e) => console.log(`      * Table [${e.table}]: ${e.error}`));
    } else {
      console.log(`    - All test-owned records deleted successfully (${dbRecordsDeleted} rows).`);
    }

    console.log(`[2] Stripe Checkout Session Expiration: ${stripeSuccess ? 'SUCCESS' : 'FAILED'}`);
    if (!stripeSuccess) {
      console.log(`    - Failed session expirations (${stripeSessionCleanupErrors.length}):`);
      stripeSessionCleanupErrors.forEach((e) => console.log(`      * Session [${e.sessionId}]: ${e.error}`));
    } else {
      console.log(`    - All ${createdStripeSessionIds.length} tracked open sessions evaluated/expired cleanly.`);
    }

    console.log(`[3] Overall Test Suite Result: ${overallSuccess ? 'SUCCESS' : 'FAILED'}`);
    if (!beforeAllPassed) {
      console.log('    - Reason: Suite setup/preflight failed during beforeAll (tests were skipped).');
    } else if (hasTestFailures) {
      console.log('    - Reason: One or more test assertions failed during execution.');
    } else if (!dbSuccess || !stripeSuccess) {
      console.log('    - Reason: Test assertions passed, but post-test cleanup encountered failures.');
    }
    console.log('================================================================\n');

    // 4. Mark suite as failed if cleanup failed and no earlier assertion or setup failed
    if (!suiteFailed && (!dbSuccess || !stripeSuccess)) {
      const summaryMsg = [
        !dbSuccess ? `Database cleanup failed on tables: ${dbCleanupErrors.map((e) => e.table).join(', ')}` : null,
        !stripeSuccess ? `Stripe session expiration failed on sessions: ${stripeSessionCleanupErrors.map((e) => e.sessionId).join(', ')}` : null,
      ].filter(Boolean).join('; ');
      throw new Error(`TEARDOWN_CLEANUP_FAILURE: Incomplete cleanup detected after successful test assertions. ${summaryMsg}`);
    }
  });

  /**
   * Helper to seed an isolated real test order in localhost:5432/leathermart_test
   */
  async function seedTestOrder(customOverrides = {}) {
    const rawToken = `token_${crypto.randomUUID()}`;
    const tokenHash = hashAccessToken(rawToken);
    const orderNumber = `TEST-${runId}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

    const category = await prisma.category.create({
      data: {
        name: `Test Cat ${runId}`,
        slug: `test-cat-${crypto.randomUUID()}`,
      },
    });
    createdCategoryIds.push(category.id);

    const product = await prisma.product.create({
      data: {
        sku: `PROD-${runId}-${crypto.randomUUID().slice(0, 8)}`,
        name: `Test Biker Jacket ${runId}`,
        slug: `test-jacket-${crypto.randomUUID()}`,
        categorySlug: category.slug,
        leatherType: 'Full-Grain Calfskin',
        description: 'Test luxury leather outerwear jacket description.',
        price: 349.0,
        isInStock: true,
        isPublished: true,
      },
    });
    createdProductIds.push(product.id);

    const variant = await prisma.productVariant.create({
      data: {
        productId: product.id,
        sku: `SKU-${crypto.randomUUID().slice(0, 8)}`,
        size: '50',
        color: 'Nero Black',
        colorHex: '#000000',
        inStock: true,
      },
    });
    createdVariantIds.push(variant.id);

    const order = await prisma.order.create({
      data: {
        orderNumber,
        customerEmail: `test-${runId}@ateliervalenti.test`,
        customerName: 'Valenti Test Client',
        currency: 'EUR',
        subtotal: 349.0,
        shippingAmount: 0.0,
        taxAmount: 0.0,
        discountAmount: customOverrides.discountAmount || 0.0,
        totalAmount: (349.0 - (customOverrides.discountAmount || 0.0)).toFixed(2),
        orderStatus: 'PENDING',
        paymentStatus: 'PENDING',
        accessTokenHash: tokenHash,
        shippingAddress: {
          line1: 'Via Montenapoleone, 27',
          city: 'Milano',
          postal_code: '20121',
          country: 'IT',
        },
        items: {
          create: [
            {
              productId: product.id,
              variantId: variant.id,
              productName: product.name,
              productSlug: product.slug,
              sku: variant.sku,
              size: variant.size,
              color: variant.color,
              quantity: 1,
              unitPrice: 349.0,
              totalPrice: 349.0,
            },
          ],
        },
        reservations: {
          create: [
            {
              productId: product.id,
              variantId: variant.id,
              quantity: 1,
              status: customOverrides.reservationStatus || 'ACTIVE',
              expiresAt: new Date(Date.now() + 30 * 60 * 1000),
            },
          ],
        },
      },
      include: {
        items: true,
        reservations: true,
      },
    });

    createdOrderIds.push(order.id);
    return { order, rawToken, product, variant };
  }

  describe('1. Real Stripe Test API Checkout Session Creation & Validation', () => {
    it('creates a genuine Stripe Checkout Session via Stripe API with EUR integer cents', async () => {
      const { order, rawToken } = await seedTestOrder();

      const result = await createAndTrackSession(order.id, rawToken);

      expect(result).toHaveProperty('sessionId');
      expect(result).toHaveProperty('sessionUrl');
      expect(result.sessionId.startsWith('cs_test_')).toBe(true);
      expect(result.sessionUrl).toContain('checkout.stripe.com');

      // Verify the session in real Stripe API
      const stripeClient = stripeService.getClient();
      const liveSession = await stripeClient.checkout.sessions.retrieve(result.sessionId);

      expect(liveSession.id).toBe(result.sessionId);
      expect(liveSession.amount_total).toBe(34900); // €349.00 in integer cents
      expect(liveSession.currency).toBe('eur');
      expect(liveSession.client_reference_id).toBe(order.id);
      expect(liveSession.status).toBe('open');

      // Verify database record in local PostgreSQL leathermart_test
      const paymentRow = await prisma.payment.findFirst({
        where: { orderId: order.id, provider: 'STRIPE' },
      });
      expect(paymentRow).toBeDefined();
      expect(paymentRow.providerOrderId).toBe(result.sessionId);
      expect(paymentRow.paymentStatus).toBe('PENDING');
      expect(Number(paymentRow.amount)).toBe(349.0);
    });

    it('idempotently reuses existing open session if within validity horizon', async () => {
      const { order, rawToken } = await seedTestOrder();

      const firstCall = await createAndTrackSession(order.id, rawToken);
      const secondCall = await createAndTrackSession(order.id, rawToken);

      expect(secondCall.sessionId).toBe(firstCall.sessionId);
      expect(secondCall.sessionUrl).toBe(firstCall.sessionUrl);
    });
  });

  describe('2. Idempotent Recovery After Dropped Creation Response', () => {
    it('recovers pending attempt with null providerOrderId by replaying identical parameters', async () => {
      const { order, rawToken } = await seedTestOrder();

      // Create initial session
      const initial = await createAndTrackSession(order.id, rawToken);

      // Simulate network response drop: reset providerOrderId to null in local database
      await prisma.payment.updateMany({
        where: { orderId: order.id, providerOrderId: initial.sessionId },
        data: { providerOrderId: null },
      });

      // Call createStripeCheckoutSession again; it must recover using the same attemptParams and idempotencyKey
      const recovered = await createAndTrackSession(order.id, rawToken);

      expect(recovered.sessionId).toBe(initial.sessionId);
      expect(recovered.sessionUrl).toBe(initial.sessionUrl);

      const dbPayment = await prisma.payment.findFirst({
        where: { orderId: order.id, provider: 'STRIPE' },
      });
      expect(dbPayment.providerOrderId).toBe(initial.sessionId);
    });
  });

  describe('3. Webhook Cryptographic Verification & Synchronous Capture Flow', () => {
    it('verifies real webhook signature, confirms order, marks payment PAID, and consumes reservation', async () => {
      const { order, rawToken } = await seedTestOrder();
      const sessionResult = await createAndTrackSession(order.id, rawToken);

      const stripeClient = stripeService.getClient();
      const liveSession = await stripeClient.checkout.sessions.retrieve(sessionResult.sessionId);

      // Construct authentic Stripe webhook event payload
      const eventPayload = trackWebhookEvent({
        id: `evt_test_sync_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
        object: 'event',
        api_version: '2026-09-30.endive',
        created: Math.floor(Date.now() / 1000),
        type: 'checkout.session.completed',
        data: {
          object: {
            ...liveSession,
            payment_status: 'paid',
            payment_intent: `pi_test_live_${Date.now()}`,
          },
        },
      });

      const rawPayload = Buffer.from(JSON.stringify(eventPayload));
      const testSecret = env.STRIPE_WEBHOOK_SECRET || 'whsec_test_secret_placeholder';
      const signature = stripeClient.webhooks.generateTestHeaderString({
        payload: rawPayload.toString('utf8'),
        secret: testSecret,
      });

      // Process event through payment service
      const webhookResult = await paymentService.processStripeWebhookEvent(rawPayload, signature);
      expect(webhookResult.status).toBe('processed');

      // Verify Order transition in local PostgreSQL
      const updatedOrder = await prisma.order.findUnique({ where: { id: order.id } });
      expect(updatedOrder.paymentStatus).toBe('PAID');
      expect(updatedOrder.orderStatus).toBe('CONFIRMED');

      // Verify Payment record transition in local PostgreSQL
      const updatedPayment = await prisma.payment.findFirst({
        where: { orderId: order.id, providerOrderId: sessionResult.sessionId },
      });
      expect(updatedPayment.paymentStatus).toBe('PAID');
      expect(updatedPayment.providerCaptureId).toBe(eventPayload.data.object.payment_intent);

      // Verify InventoryReservation consumption
      const updatedReservation = await prisma.inventoryReservation.findFirst({
        where: { orderId: order.id },
      });
      expect(updatedReservation.status).toBe('CONSUMED');

      // Verify OrderStatusHistory record
      const history = await prisma.orderStatusHistory.findFirst({
        where: { orderId: order.id },
        orderBy: { createdAt: 'desc' },
      });
      expect(history.newStatus).toBe('CONFIRMED');
      expect(history.changedBy).toBe('stripe_webhook');
    });

    it('idempotently handles duplicate delivery of checkout.session.completed', async () => {
      const { order, rawToken } = await seedTestOrder();
      const sessionResult = await createAndTrackSession(order.id, rawToken);

      const stripeClient = stripeService.getClient();
      const liveSession = await stripeClient.checkout.sessions.retrieve(sessionResult.sessionId);

      const eventPayload = trackWebhookEvent({
        id: `evt_test_dup_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
        object: 'event',
        api_version: '2026-09-30.endive',
        created: Math.floor(Date.now() / 1000),
        type: 'checkout.session.completed',
        data: {
          object: {
            ...liveSession,
            payment_status: 'paid',
            payment_intent: `pi_test_dup_${Date.now()}`,
          },
        },
      });

      const rawPayload = Buffer.from(JSON.stringify(eventPayload));
      const testSecret = env.STRIPE_WEBHOOK_SECRET || 'whsec_test_secret_placeholder';
      const signature = stripeClient.webhooks.generateTestHeaderString({
        payload: rawPayload.toString('utf8'),
        secret: testSecret,
      });

      // Delivery A
      const resA = await paymentService.processStripeWebhookEvent(rawPayload, signature);
      expect(resA.status).toBe('processed');

      // Delivery B (duplicate)
      const resB = await paymentService.processStripeWebhookEvent(rawPayload, signature);
      expect(resB.status).toBe('already_processed');

      // Confirm payment remains exactly PAID once
      const payments = await prisma.payment.findMany({ where: { orderId: order.id } });
      expect(payments.length).toBe(1);
      expect(payments[0].paymentStatus).toBe('PAID');
    });
  });

  describe('4. Delayed Asynchronous Payment Flow & Lifecycle', () => {
    it('holds order in PENDING and extends hold to 7 calendar days when payment_status is unpaid', async () => {
      const { order, rawToken } = await seedTestOrder();
      const sessionResult = await createAndTrackSession(order.id, rawToken);

      const stripeClient = stripeService.getClient();
      const liveSession = await stripeClient.checkout.sessions.retrieve(sessionResult.sessionId);

      // Async payment initiated (e.g. SEPA bank debit)
      const eventPayload = trackWebhookEvent({
        id: `evt_test_async_init_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
        object: 'event',
        api_version: '2026-09-30.endive',
        created: Math.floor(Date.now() / 1000),
        type: 'checkout.session.completed',
        data: {
          object: {
            ...liveSession,
            payment_status: 'unpaid',
            payment_method_types: ['sepa_debit'],
          },
        },
      });

      const rawPayload = Buffer.from(JSON.stringify(eventPayload));
      const testSecret = env.STRIPE_WEBHOOK_SECRET || 'whsec_test_secret_placeholder';
      const signature = stripeClient.webhooks.generateTestHeaderString({
        payload: rawPayload.toString('utf8'),
        secret: testSecret,
      });

      const res = await paymentService.processStripeWebhookEvent(rawPayload, signature);
      expect(res.status).toBe('processed');

      // Order must remain PENDING (not confirmed prematurely)
      const dbOrder = await prisma.order.findUnique({ where: { id: order.id } });
      expect(dbOrder.orderStatus).toBe('PENDING');
      expect(dbOrder.paymentStatus).toBe('PENDING');

      // Reservation must be extended to ~7 calendar days
      const reservation = await prisma.inventoryReservation.findFirst({ where: { orderId: order.id } });
      expect(reservation.status).toBe('ACTIVE');
      const sevenDaysFromNow = Date.now() + 6 * 24 * 60 * 60 * 1000;
      expect(new Date(reservation.expiresAt).getTime()).toBeGreaterThan(sevenDaysFromNow);
    });

    it('transitions to CONFIRMED and consumes reservation upon checkout.session.async_payment_succeeded', async () => {
      const { order, rawToken } = await seedTestOrder();
      const sessionResult = await createAndTrackSession(order.id, rawToken);

      const eventPayload = trackWebhookEvent({
        id: `evt_test_async_succ_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
        object: 'event',
        api_version: '2026-09-30.endive',
        created: Math.floor(Date.now() / 1000),
        type: 'checkout.session.async_payment_succeeded',
        data: {
          object: {
            id: sessionResult.sessionId,
            client_reference_id: order.id,
            payment_intent: `pi_test_async_cleared_${Date.now()}`,
          },
        },
      });

      const rawPayload = Buffer.from(JSON.stringify(eventPayload));
      const testSecret = env.STRIPE_WEBHOOK_SECRET || 'whsec_test_secret_placeholder';
      const signature = stripeService.getClient().webhooks.generateTestHeaderString({
        payload: rawPayload.toString('utf8'),
        secret: testSecret,
      });

      const res = await paymentService.processStripeWebhookEvent(rawPayload, signature);
      expect(res.status).toBe('processed');

      const dbOrder = await prisma.order.findUnique({ where: { id: order.id } });
      expect(dbOrder.orderStatus).toBe('CONFIRMED');
      expect(dbOrder.paymentStatus).toBe('PAID');

      const dbPayment = await prisma.payment.findFirst({ where: { orderId: order.id } });
      expect(dbPayment.paymentStatus).toBe('PAID');

      const dbReservation = await prisma.inventoryReservation.findFirst({ where: { orderId: order.id } });
      expect(dbReservation.status).toBe('CONSUMED');
    });

    it('cancels order, marks payment FAILED, and releases reservation on checkout.session.async_payment_failed', async () => {
      const { order, rawToken } = await seedTestOrder();
      const sessionResult = await createAndTrackSession(order.id, rawToken);

      const eventPayload = trackWebhookEvent({
        id: `evt_test_async_fail_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
        object: 'event',
        api_version: '2026-09-30.endive',
        created: Math.floor(Date.now() / 1000),
        type: 'checkout.session.async_payment_failed',
        data: {
          object: {
            id: sessionResult.sessionId,
            client_reference_id: order.id,
          },
        },
      });

      const rawPayload = Buffer.from(JSON.stringify(eventPayload));
      const testSecret = env.STRIPE_WEBHOOK_SECRET || 'whsec_test_secret_placeholder';
      const signature = stripeService.getClient().webhooks.generateTestHeaderString({
        payload: rawPayload.toString('utf8'),
        secret: testSecret,
      });

      const res = await paymentService.processStripeWebhookEvent(rawPayload, signature);
      expect(res.status).toBe('processed');

      const dbOrder = await prisma.order.findUnique({ where: { id: order.id } });
      expect(dbOrder.orderStatus).toBe('CANCELLED');
      expect(dbOrder.paymentStatus).toBe('FAILED');

      const dbPayment = await prisma.payment.findFirst({ where: { orderId: order.id } });
      expect(dbPayment.paymentStatus).toBe('FAILED');

      const dbReservation = await prisma.inventoryReservation.findFirst({ where: { orderId: order.id } });
      expect(dbReservation.status).toBe('RELEASED');
    });
  });

  describe('5. Checkout Session Expiration & Anomaly Quarantine', () => {
    it('cancels order and releases reservation on checkout.session.expired', async () => {
      const { order, rawToken } = await seedTestOrder();
      const sessionResult = await createAndTrackSession(order.id, rawToken);

      const eventPayload = trackWebhookEvent({
        id: `evt_test_exp_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
        object: 'event',
        api_version: '2026-09-30.endive',
        created: Math.floor(Date.now() / 1000),
        type: 'checkout.session.expired',
        data: {
          object: {
            id: sessionResult.sessionId,
            client_reference_id: order.id,
          },
        },
      });

      const rawPayload = Buffer.from(JSON.stringify(eventPayload));
      const testSecret = env.STRIPE_WEBHOOK_SECRET || 'whsec_test_secret_placeholder';
      const signature = stripeService.getClient().webhooks.generateTestHeaderString({
        payload: rawPayload.toString('utf8'),
        secret: testSecret,
      });

      const res = await paymentService.processStripeWebhookEvent(rawPayload, signature);
      expect(res.status).toBe('processed');

      const dbOrder = await prisma.order.findUnique({ where: { id: order.id } });
      expect(dbOrder.orderStatus).toBe('CANCELLED');

      const dbPayment = await prisma.payment.findFirst({ where: { orderId: order.id } });
      expect(dbPayment.paymentStatus).toBe('CANCELLED');

      const dbReservation = await prisma.inventoryReservation.findFirst({ where: { orderId: order.id } });
      expect(dbReservation.status).toBe('RELEASED');
    });

    it('quarantines webhook event on amount discrepancy and preserves original order state', async () => {
      const { order, rawToken } = await seedTestOrder();
      const sessionResult = await createAndTrackSession(order.id, rawToken);

      const eventPayload = trackWebhookEvent({
        id: `evt_test_mismatch_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
        object: 'event',
        api_version: '2026-09-30.endive',
        created: Math.floor(Date.now() / 1000),
        type: 'checkout.session.completed',
        data: {
          object: {
            id: sessionResult.sessionId,
            client_reference_id: order.id,
            payment_status: 'paid',
            currency: 'eur',
            amount_total: 10000, // €100.00 instead of €349.00
          },
        },
      });

      const rawPayload = Buffer.from(JSON.stringify(eventPayload));
      const testSecret = env.STRIPE_WEBHOOK_SECRET || 'whsec_test_secret_placeholder';
      const signature = stripeService.getClient().webhooks.generateTestHeaderString({
        payload: rawPayload.toString('utf8'),
        secret: testSecret,
      });

      const res = await paymentService.processStripeWebhookEvent(rawPayload, signature);
      expect(res.status).toBe('quarantined');
      expect(res.reason).toContain('QUARANTINE_AMOUNT_MISMATCH');

      // Order must remain unmodified in PENDING state
      const dbOrder = await prisma.order.findUnique({ where: { id: order.id } });
      expect(dbOrder.orderStatus).toBe('PENDING');
      expect(dbOrder.paymentStatus).toBe('PENDING');

      // Webhook event table should record FAILED processing status with error message
      const webhookEventRecord = await prisma.paymentWebhookEvent.findFirst({
        where: { providerEventId: eventPayload.id },
      });
      expect(webhookEventRecord.processingStatus).toBe('FAILED');
      expect(webhookEventRecord.errorMessage).toContain('QUARANTINE_AMOUNT_MISMATCH');
    });

    it('protects inventory reallocation when payment succeeds after reservation was already released', async () => {
      // 1. Seed order with active reservation
      const { order, rawToken } = await seedTestOrder();

      // 2. Create genuine Checkout Session while reservation is active
      const sessionResult = await createAndTrackSession(order.id, rawToken);

      // 3. Simulate reservation expiration / release after session creation
      await prisma.inventoryReservation.updateMany({
        where: { orderId: order.id },
        data: { status: 'RELEASED' },
      });

      // 4. Simulate stock taken by another customer: mark variant inStock = false
      const orderItem = await prisma.orderItem.findFirst({ where: { orderId: order.id } });
      await prisma.productVariant.update({
        where: { id: orderItem.variantId },
        data: { inStock: false },
      });

      const eventPayload = trackWebhookEvent({
        id: `evt_test_realloc_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
        object: 'event',
        api_version: '2026-09-30.endive',
        created: Math.floor(Date.now() / 1000),
        type: 'checkout.session.completed',
        data: {
          object: {
            id: sessionResult.sessionId,
            client_reference_id: order.id,
            payment_status: 'paid',
            currency: 'eur',
            amount_total: 34900,
            payment_intent: `pi_test_realloc_${Date.now()}`,
          },
        },
      });

      const rawPayload = Buffer.from(JSON.stringify(eventPayload));
      const testSecret = env.STRIPE_WEBHOOK_SECRET || 'whsec_test_secret_placeholder';
      const signature = stripeService.getClient().webhooks.generateTestHeaderString({
        payload: rawPayload.toString('utf8'),
        secret: testSecret,
      });

      const res = await paymentService.processStripeWebhookEvent(rawPayload, signature);
      expect(res.status).toBe('processed');

      // Payment is marked PAID, but Order is marked PROCESSING (concierge allocation/refund)
      const dbOrder = await prisma.order.findUnique({ where: { id: order.id } });
      expect(dbOrder.paymentStatus).toBe('PAID');
      expect(dbOrder.orderStatus).toBe('PROCESSING');
      expect(dbOrder.customerNotes).toContain('[INVENTORY_REALLOCATED_ACTION_REQUIRED]');

      // Inventory reservation remains RELEASED and was not CONSUMED
      const dbReservation = await prisma.inventoryReservation.findFirst({
        where: { orderId: order.id },
      });
      expect(dbReservation.status).toBe('RELEASED');
    });
  });
});
