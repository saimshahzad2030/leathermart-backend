import crypto from 'crypto';
import { prisma } from '../lib/prisma.js';
import { paypalService } from './paypal.service.js';
import { stripeService, SUPPORTED_STRIPE_CURRENCIES, toStripeMinorUnits } from './stripe.service.js';
import { inventoryService } from './inventory.service.js';
import { orderService } from './order.service.js';
import { EmailService } from './email.service.js';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

class PaymentService {
  /**
   * Initializes a PayPal payment session for a pending Order.
   * Requires the guest order raw access token to authorize session creation.
   * Compares token with stored SHA-256 hash to prevent cross-customer hijacking.
   * Rejects unsupported currencies such as PKR immediately.
   *
   * @param {string} orderId
   * @param {string} rawAccessToken
   * @returns {Promise<Object>}
   */
  async createPayPalOrder(orderId, rawAccessToken) {
    if (!orderId || !rawAccessToken) {
      const err = new Error('Order ID and guest access token are required to initiate payment.');
      err.statusCode = 401;
      err.errorCode = 'ERR_UNAUTHORIZED_PAYMENT_INITIATION';
      throw err;
    }

    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: true,
        payments: true,
      },
    });

    if (!order) {
      const err = new Error(`Order not found with ID ${orderId}`);
      err.statusCode = 404;
      err.errorCode = 'ERR_ORDER_NOT_FOUND';
      throw err;
    }

    // Verify guest authorization via SHA-256 hash comparison
    const providedHash = orderService.hashToken(rawAccessToken);
    if (order.accessTokenHash !== providedHash) {
      const err = new Error('Unauthorized: Invalid order access credentials.');
      err.statusCode = 403;
      err.errorCode = 'ERR_FORBIDDEN_ORDER_ACCESS';
      throw err;
    }

    if (order.paymentStatus === 'PAID') {
      const err = new Error('This order has already been paid.');
      err.statusCode = 400;
      err.errorCode = 'ERR_ORDER_ALREADY_PAID';
      throw err;
    }

    if (order.orderStatus === 'CANCELLED') {
      const err = new Error('Cannot initiate payment for a cancelled order.');
      err.statusCode = 400;
      err.errorCode = 'ERR_ORDER_CANCELLED';
      throw err;
    }

    // Explicit rejection of PKR for PayPal
    if (order.currency === 'PKR') {
      const err = new Error('PayPal does not support payments in PKR. Please use EUR or choose an alternative payment method.');
      err.statusCode = 400;
      err.errorCode = 'ERR_PAYPAL_UNSUPPORTED_CURRENCY';
      throw err;
    }

    // Check reservation status before creating payment session
    const hasActive = await inventoryService.hasActiveReservation(prisma, order.id);
    if (!hasActive) {
      const err = new Error('Your cart reservation has expired. Please re-initiate checkout to secure available pieces.');
      err.statusCode = 409;
      err.errorCode = 'ERR_RESERVATION_EXPIRED';
      throw err;
    }

    // Call PayPal Orders v2 API
    const paypalResponse = await paypalService.createOrder(order);
    const paypalOrderId = paypalResponse.id;

    // Record or update Payment record
    const payment = await prisma.payment.upsert({
      where: {
        provider_providerOrderId: {
          provider: 'PAYPAL',
          providerOrderId: paypalOrderId,
        },
      },
      update: {
        amount: order.totalAmount,
        currency: order.currency,
        rawProviderResponse: paypalResponse,
      },
      create: {
        orderId: order.id,
        provider: 'PAYPAL',
        providerOrderId: paypalOrderId,
        amount: order.totalAmount,
        currency: order.currency,
        paymentStatus: 'PENDING',
        rawProviderResponse: paypalResponse,
      },
    });

    return {
      paypalOrderId,
      paymentId: payment.id,
      approvalUrl: paypalResponse.links?.find((l) => l.rel === 'approve')?.href,
    };
  }

  /**
   * Authoritative server-side capture of a PayPal order.
   * Requires guest access token verification for storefront callers.
   * Idempotent: repeated calls return existing capture status without duplicate charges.
   * Performs rigorous validation:
   * 1. Status is COMPLETED.
   * 2. Captured amount matches internal order total.
   * 3. Captured currency matches internal order currency.
   * 4. PayPal order ID belongs to expected internal payment and order.
   * 5. Capture ID is not already linked to another order/payment.
   * 6. Reconciles inventory reservations safely if approval or capture occurred late.
   *
   * @param {string} paypalOrderId
   * @param {string} [rawAccessToken]
   * @returns {Promise<Object>}
   */
  async capturePayPalOrder(paypalOrderId, rawAccessToken = null) {
    if (!paypalOrderId) {
      const err = new Error('PayPal Order ID is required');
      err.statusCode = 400;
      err.errorCode = 'ERR_MISSING_PAYPAL_ORDER_ID';
      throw err;
    }

    // Find existing internal Payment record
    const existingPayment = await prisma.payment.findFirst({
      where: {
        provider: 'PAYPAL',
        providerOrderId: paypalOrderId,
      },
      include: {
        order: true,
      },
    });

    if (!existingPayment) {
      const err = new Error('No payment session found matching this PayPal order ID.');
      err.statusCode = 404;
      err.errorCode = 'ERR_PAYMENT_SESSION_NOT_FOUND';
      throw err;
    }

    const targetOrder = existingPayment.order;

    // Authorization: If guest access token is provided, verify against stored hash
    if (rawAccessToken) {
      const providedHash = orderService.hashToken(rawAccessToken);
      if (targetOrder.accessTokenHash !== providedHash) {
        const err = new Error('Unauthorized: You do not have permission to capture payment for this order.');
        err.statusCode = 403;
        err.errorCode = 'ERR_FORBIDDEN_CAPTURE_ACCESS';
        throw err;
      }
    }

    // Idempotency: Return immediately if already captured and marked PAID
    if (existingPayment.paymentStatus === 'PAID') {
      logger.info('Payment was already captured and processed idempotently', { paypalOrderId });
      return {
        alreadyCaptured: true,
        payment: existingPayment,
        order: targetOrder,
      };
    }

    // Execute capture on PayPal API
    const captureResponse = await paypalService.captureOrder(paypalOrderId);
    const captureUnit = captureResponse.purchase_units?.[0]?.payments?.captures?.[0];
    const captureId = captureUnit?.id;
    const captureStatus = (captureUnit?.status || captureResponse.status || '').toUpperCase();
    const capturedAmountVal = parseFloat(captureUnit?.amount?.value ?? 0);
    const capturedCurrency = (captureUnit?.amount?.currency_code || '').toUpperCase();

    // 1. Verify capture status
    if (captureStatus !== 'COMPLETED') {
      logger.warn('PayPal capture did not complete', { paypalOrderId, captureStatus });
      const err = new Error(`Payment capture incomplete with status: ${captureStatus}`);
      err.statusCode = 400;
      err.errorCode = 'ERR_PAYPAL_CAPTURE_INCOMPLETE';
      err.details = captureResponse;
      throw err;
    }

    // 2. Verify captured currency
    if (capturedCurrency !== targetOrder.currency.toUpperCase()) {
      logger.error('PayPal capture currency mismatch', {
        expected: targetOrder.currency,
        received: capturedCurrency,
      });
      const err = new Error(`Payment currency mismatch: expected ${targetOrder.currency}, received ${capturedCurrency}`);
      err.statusCode = 400;
      err.errorCode = 'ERR_PAYMENT_CURRENCY_MISMATCH';
      throw err;
    }

    // 3. Verify captured amount
    const expectedAmount = parseFloat(targetOrder.totalAmount);
    if (Math.abs(capturedAmountVal - expectedAmount) > 0.01) {
      logger.error('PayPal capture amount mismatch', {
        expected: expectedAmount,
        received: capturedAmountVal,
      });
      const err = new Error(`Payment amount mismatch: expected ${expectedAmount}, received ${capturedAmountVal}`);
      err.statusCode = 400;
      err.errorCode = 'ERR_PAYMENT_AMOUNT_MISMATCH';
      throw err;
    }

    // 4. Verify capture ID uniqueness across payments
    if (captureId) {
      const duplicateCapture = await prisma.payment.findFirst({
        where: {
          provider: 'PAYPAL',
          providerCaptureId: captureId,
          id: { not: existingPayment.id },
        },
      });

      if (duplicateCapture) {
        logger.error('PayPal capture ID already associated with another payment record', { captureId });
        const err = new Error('Capture ID is already associated with another payment.');
        err.statusCode = 409;
        err.errorCode = 'ERR_DUPLICATE_CAPTURE_ID';
        throw err;
      }
    }

    // Atomic transaction: mark Payment PAID, Order CONFIRMED & PAID, consume/reconcile reservations
    const result = await prisma.$transaction(async (tx) => {
      const updatedPayment = await tx.payment.update({
        where: { id: existingPayment.id },
        data: {
          providerCaptureId: captureId,
          paymentStatus: 'PAID',
          paidAt: new Date(),
          rawProviderResponse: captureResponse,
        },
      });

      // Safely consume or reconcile inventory reservations using row-level locking
      const inventoryResult = await inventoryService.consumeReservations(tx, targetOrder.id, targetOrder.items);
      const isReallocated = !inventoryResult.success && inventoryResult.reason === 'INVENTORY_REALLOCATED';

      // If inventory was reallocated to another customer due to late payment,
      // order status transitions to PROCESSING (or manual review flag in notes) rather than CONFIRMED,
      // and payment remains strictly recorded as PAID!
      const newOrderStatus = isReallocated ? 'PROCESSING' : 'CONFIRMED';
      const historyNote = isReallocated
        ? `[ALERT] Payment captured successfully (${captureId}), but inventory was reallocated to another customer during expired holding period. Flagged for manual concierge allocation or refund.`
        : `Payment captured successfully via PayPal (Capture ID: ${captureId || 'N/A'}, Amount: ${capturedAmountVal} ${capturedCurrency}).`;

      const updatedOrder = await tx.order.update({
        where: { id: targetOrder.id },
        data: {
          paymentStatus: 'PAID',
          orderStatus: newOrderStatus,
          customerNotes: isReallocated
            ? (targetOrder.customerNotes ? `${targetOrder.customerNotes} | ` : '') + '[INVENTORY_REALLOCATED_ACTION_REQUIRED]'
            : targetOrder.customerNotes,
        },
        include: { items: true },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: targetOrder.id,
          previousStatus: targetOrder.orderStatus,
          newStatus: newOrderStatus,
          changedBy: 'paypal_capture',
          note: historyNote,
        },
      });

      return { payment: updatedPayment, order: updatedOrder, inventoryReallocated: isReallocated };
    });

    // Send confirmation email asynchronously
    try {
      await EmailService.sendPaymentNotification?.(result.order, 'PAYMENT_SUCCESS');
    } catch (e) {
      logger.warn('Non-fatal: Failed to send payment confirmation email', { error: e.message });
    }

    return result;
  }

  /**
   * Processes incoming PayPal Webhooks with signature validation, idempotent duplicate detection,
   * amount/currency reconciliation, and anti-downgrade logic.
   *
   * @param {Object} headers
   * @param {Object} rawBody
   * @returns {Promise<Object>}
   */
  async processWebhookEvent(headers, rawBody) {
    const isVerified = await paypalService.verifyWebhookSignature(headers, rawBody);
    if (!isVerified) {
      const err = new Error('Invalid or unverified PayPal webhook signature.');
      err.statusCode = 401;
      err.errorCode = 'ERR_WEBHOOK_VERIFICATION_FAILED';
      throw err;
    }

    const event = typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody;
    const eventId = event.id;
    const eventType = event.event_type;

    if (!eventId || !eventType) {
      const err = new Error('Malformed webhook payload: missing event ID or type.');
      err.statusCode = 400;
      err.errorCode = 'ERR_INVALID_WEBHOOK_PAYLOAD';
      throw err;
    }

    // Idempotency: check if event was already processed
    const existingLog = await prisma.paymentWebhookEvent.findUnique({
      where: {
        provider_providerEventId: {
          provider: 'PAYPAL',
          providerEventId: eventId,
        },
      },
    });

    if (existingLog && existingLog.processingStatus === 'PROCESSED') {
      logger.info('Duplicate webhook event received; returning idempotent success', { eventId, eventType });
      return { status: 'already_processed', eventId };
    }

    const webhookRecord = await prisma.paymentWebhookEvent.upsert({
      where: {
        provider_providerEventId: {
          provider: 'PAYPAL',
          providerEventId: eventId,
        },
      },
      update: {
        eventType,
        rawEvent: event,
      },
      create: {
        provider: 'PAYPAL',
        providerEventId: eventId,
        eventType,
        processingStatus: 'PENDING',
        rawEvent: event,
      },
    });

    try {
      switch (eventType) {
        case 'PAYMENT.CAPTURE.COMPLETED': {
          const captureId = event.resource?.id;
          const captureStatus = (event.resource?.status || '').toUpperCase();
          const customOrderId = event.resource?.custom_id;
          const orderNumber = event.resource?.supplementary_data?.related_ids?.order_id;
          const eventAmount = parseFloat(event.resource?.amount?.value ?? 0);
          const eventCurrency = (event.resource?.amount?.currency_code || '').toUpperCase();

          if (captureStatus !== 'COMPLETED') {
            logger.warn('PAYMENT.CAPTURE.COMPLETED received with non-completed status', { captureStatus, captureId });
            break;
          }

          // Locate internal Payment or Order
          const payment = await prisma.payment.findFirst({
            where: {
              OR: [
                { providerCaptureId: captureId },
                { providerOrderId: orderNumber },
              ],
            },
            include: { order: true },
          });

          let targetOrder = payment?.order;
          if (!targetOrder && (customOrderId || orderNumber)) {
            targetOrder = await prisma.order.findFirst({
              where: {
                OR: [
                  ...(customOrderId ? [{ id: customOrderId }] : []),
                  ...(orderNumber ? [{ orderNumber }] : []),
                ],
              },
            });
          }

          if (targetOrder) {
            // Verify amount & currency match
            const expectedAmount = parseFloat(targetOrder.totalAmount);
            if (
              Math.abs(eventAmount - expectedAmount) <= 0.01 &&
              eventCurrency === targetOrder.currency.toUpperCase()
            ) {
              if (targetOrder.paymentStatus !== 'PAID') {
                await prisma.$transaction(async (tx) => {
                  await tx.payment.upsert({
                    where: {
                      provider_providerCaptureId: {
                        provider: 'PAYPAL',
                        providerCaptureId: captureId,
                      },
                    },
                    update: {
                      paymentStatus: 'PAID',
                      paidAt: new Date(),
                      rawProviderResponse: event.resource,
                    },
                    create: {
                      orderId: targetOrder.id,
                      provider: 'PAYPAL',
                      providerCaptureId: captureId,
                      amount: targetOrder.totalAmount,
                      currency: targetOrder.currency,
                      paymentStatus: 'PAID',
                      paidAt: new Date(),
                      rawProviderResponse: event.resource,
                    },
                  });

                  // Safely consume or reconcile inventory reservations
                  const inventoryResult = await inventoryService.consumeReservations(tx, targetOrder.id, targetOrder.items);
                  const isReallocated = !inventoryResult.success && inventoryResult.reason === 'INVENTORY_REALLOCATED';
                  const newOrderStatus = isReallocated ? 'PROCESSING' : 'CONFIRMED';
                  const historyNote = isReallocated
                    ? `[ALERT] Payment marked PAID via webhook PAYMENT.CAPTURE.COMPLETED (${captureId}), but inventory was reallocated to another customer during expired holding period. Flagged for manual concierge allocation or refund.`
                    : `Payment marked PAID via webhook PAYMENT.CAPTURE.COMPLETED (Capture ID: ${captureId}).`;

                  await tx.order.update({
                    where: { id: targetOrder.id },
                    data: {
                      paymentStatus: 'PAID',
                      orderStatus: newOrderStatus,
                      customerNotes: isReallocated
                        ? (targetOrder.customerNotes ? `${targetOrder.customerNotes} | ` : '') + '[INVENTORY_REALLOCATED_ACTION_REQUIRED]'
                        : targetOrder.customerNotes,
                    },
                  });

                  await tx.orderStatusHistory.create({
                    data: {
                      orderId: targetOrder.id,
                      previousStatus: targetOrder.orderStatus,
                      newStatus: newOrderStatus,
                      changedBy: 'paypal_webhook',
                      note: historyNote,
                    },
                  });
                });
              }
            } else {
              logger.error('Webhook capture amount or currency mismatch with target order', {
                expected: { amount: expectedAmount, currency: targetOrder.currency },
                received: { amount: eventAmount, currency: eventCurrency },
              });
            }
          }
          break;
        }

        case 'PAYMENT.CAPTURE.DENIED':
        case 'PAYMENT.CAPTURE.FAILED': {
          const customOrderId = event.resource?.custom_id;
          if (customOrderId) {
            const targetOrder = await prisma.order.findUnique({ where: { id: customOrderId } });
            // Monotonic state protection: never downgrade a PAID order
            if (targetOrder && targetOrder.paymentStatus !== 'PAID') {
              await prisma.$transaction(async (tx) => {
                await tx.order.update({
                  where: { id: targetOrder.id },
                  data: { paymentStatus: 'FAILED' },
                });
                await inventoryService.releaseReservations(tx, targetOrder.id);
              });
            }
          }
          break;
        }

        case 'CHECKOUT.ORDER.APPROVED': {
          // Never mark order PAID solely on approval webhook
          logger.info('Webhook CHECKOUT.ORDER.APPROVED logged. Awaiting capture completion.', {
            orderId: event.resource?.id,
          });
          break;
        }

        default:
          logger.info(`Unhandled PayPal webhook event type: ${eventType}`);
          break;
      }

      await prisma.paymentWebhookEvent.update({
        where: { id: webhookRecord.id },
        data: {
          processingStatus: 'PROCESSED',
          processedAt: new Date(),
        },
      });

      return { status: 'processed', eventId };
    } catch (processErr) {
      logger.error('Failed to process webhook event', { eventId, error: processErr.message });
      await prisma.paymentWebhookEvent.update({
        where: { id: webhookRecord.id },
        data: {
          processingStatus: 'FAILED',
          errorMessage: processErr.message,
        },
      });
      throw processErr;
    }
  }

  /**
   * Safe reservation restore helper when session creation fails deterministically.
   * Only restores if reservation is still ACTIVE. If original 20-minute cart window
   * has already lapsed in the past, marks it RELEASED immediately.
   */
  async _safeRestoreReservationAfterFailedAttempt(orderId, orderCreatedAt) {
    try {
      await prisma.$transaction(async (tx) => {
        const active = await tx.inventoryReservation.findMany({
          where: { orderId, status: 'ACTIVE' },
        });
        if (!active || active.length === 0) return;

        const originalExpiry = new Date(new Date(orderCreatedAt).getTime() + 20 * 60 * 1000);
        const now = new Date();

        if (originalExpiry > now) {
          await tx.inventoryReservation.updateMany({
            where: { orderId, status: 'ACTIVE' },
            data: { expiresAt: originalExpiry },
          });
        } else {
          await tx.inventoryReservation.updateMany({
            where: { orderId, status: 'ACTIVE' },
            data: { status: 'RELEASED' },
          });
        }
      });
    } catch (err) {
      logger.error('Failed to restore reservation after failed Stripe attempt', { orderId, error: err.message });
    }
  }

  /**
   * Initiates a Stripe Checkout Session with deterministic attempt generation,
   * two-phase reservation pre-extension, and strict EUR integer cent arithmetic.
   *
   * @param {string} orderId
   * @param {string} rawAccessToken
   * @param {Object} [customUrls]
   * @returns {Promise<{sessionId: string, sessionUrl: string}>}
   */
  async createStripeCheckoutSession(orderId, rawAccessToken, customUrls = {}) {
    if (!orderId || !rawAccessToken) {
      const err = new Error('Order ID and guest access token are required to initiate payment.');
      err.statusCode = 401;
      err.errorCode = 'ERR_UNAUTHORIZED_PAYMENT_INITIATION';
      throw err;
    }

    // Step 1: Pre-flight & Pre-persist attempt within Order FOR UPDATE lock
    const phase1Result = await prisma.$transaction(async (tx) => {
      // Execute exclusive lock on parent Order row
      const orderRows = await tx.$queryRaw`
        SELECT id, order_number, customer_email, customer_name, currency, subtotal, 
               shipping_amount, tax_amount, discount_amount, total_amount, 
               order_status, payment_status, access_token_hash, created_at, updated_at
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

      // Verify guest authorization token hash
      const providedHash = orderService.hashToken(rawAccessToken);
      if (order.access_token_hash !== providedHash) {
        const err = new Error('Unauthorized: Invalid order access credentials.');
        err.statusCode = 403;
        err.errorCode = 'ERR_FORBIDDEN_ORDER_ACCESS';
        throw err;
      }

      if (order.payment_status === 'PAID') {
        const err = new Error('This order has already been paid.');
        err.statusCode = 400;
        err.errorCode = 'ERR_ORDER_ALREADY_PAID';
        throw err;
      }

      if (order.order_status === 'CANCELLED') {
        const err = new Error('Cannot initiate payment for a cancelled order.');
        err.statusCode = 400;
        err.errorCode = 'ERR_ORDER_CANCELLED';
        throw err;
      }

      const orderCurrency = String(order.currency || '').trim().toUpperCase();
      if (!SUPPORTED_STRIPE_CURRENCIES.includes(orderCurrency)) {
        const err = new Error(`Stripe Checkout currently supports EUR and PKR payments only. Order currency is ${order.currency}.`);
        err.statusCode = 400;
        err.errorCode = 'ERR_UNSUPPORTED_PAYMENT_CURRENCY';
        throw err;
      }

      // Check active reservation exists
      const hasActive = await inventoryService.hasActiveReservation(tx, order.id);
      if (!hasActive) {
        const err = new Error('Your cart reservation has expired. Please re-initiate checkout to secure available pieces.');
        err.statusCode = 409;
        err.errorCode = 'ERR_RESERVATION_EXPIRED';
        throw err;
      }

      // Check for existing active attempt that is still valid
      const existingPending = await tx.payment.findFirst({
        where: {
          orderId: order.id,
          provider: 'STRIPE',
          paymentStatus: 'PENDING',
        },
        orderBy: { createdAt: 'desc' },
      });

      if (existingPending && existingPending.providerOrderId) {
        const storedSession = existingPending.rawProviderResponse?.session;
        const storedExpiresAt = existingPending.rawProviderResponse?.attemptParams?.expiresAt;
        if (storedSession?.url && storedExpiresAt && storedExpiresAt > Math.floor(Date.now() / 1000) + 120) {
          return {
            isReused: true,
            sessionId: existingPending.providerOrderId,
            sessionUrl: storedSession.url,
          };
        }
      }

      // Fetch items for line item construction
      const items = await tx.orderItem.findMany({
        where: { orderId: order.id },
      });

      let paymentId;
      let attemptParams;
      let isRecoveringAttempt = false;

      // Handle existing pending attempt with null providerOrderId (e.g. prior network timeout)
      if (existingPending && !existingPending.providerOrderId) {
        const persistedParams = existingPending.rawProviderResponse?.attemptParams;
        const attemptCreatedAt = new Date(existingPending.createdAt || Date.now()).getTime();
        const attemptAgeMs = Date.now() - attemptCreatedAt;
        const STRIPE_IDEMPOTENCY_RETENTION_MS = 24 * 60 * 60 * 1000; // 24 hours

        // Check if attempt exceeded Stripe's 24-hour idempotency retention window
        if (attemptAgeMs > STRIPE_IDEMPOTENCY_RETENTION_MS) {
          logger.warn('Pending Stripe payment attempt exceeded 24-hour idempotency retention window; requiring reconciliation', {
            paymentId: existingPending.id,
            orderId: order.id,
            attemptAgeMs,
          });
          await tx.payment.update({
            where: { id: existingPending.id },
            data: {
              paymentStatus: 'CANCELLED',
              failureReason: 'EXCEEDED_STRIPE_IDEMPOTENCY_RETENTION_WINDOW',
            },
          });
          const err = new Error(
            'Previous payment attempt exceeded the 24-hour idempotency window and cannot be safely replayed. Please restart checkout.'
          );
          err.statusCode = 409;
          err.errorCode = 'ERR_PAYMENT_ATTEMPT_STALE';
          throw err;
        }

        // Check if attempt has valid parameters and has not expired past its intended checkout horizon
        const nowSec = Math.floor(Date.now() / 1000);
        if (persistedParams && persistedParams.expiresAt > nowSec + 120) {
          paymentId = existingPending.id;
          attemptParams = persistedParams;
          isRecoveringAttempt = true;

          logger.info('Recovering unresolved pending Stripe attempt with identical parameters and idempotency key', {
            paymentId,
            orderId: order.id,
            idempotencyKey: attemptParams.idempotencyKey,
          });
        } else {
          // Attempt expired; cancel stale attempt record before creating a fresh one
          await tx.payment.update({
            where: { id: existingPending.id },
            data: {
              paymentStatus: 'CANCELLED',
              failureReason: 'ATTEMPT_EXPIRED_BEFORE_SESSION_COMPLETION',
            },
          });
        }
      }

      if (!isRecoveringAttempt) {
        // Generate explicit UUID upfront for attempt stability
        paymentId = crypto.randomUUID();
        const attemptExpiresAt = Math.floor(Date.now() / 1000) + (35 * 60); // 35m safe horizon
        const idempotencyKey = `stripe-checkout-${paymentId}`;
        const couponId = `discount_${order.id}_att_${paymentId}`;

        const subtotalCents = toStripeMinorUnits(order.subtotal, orderCurrency);
        const shippingCents = toStripeMinorUnits(order.shipping_amount || 0, orderCurrency);
        const taxCents = toStripeMinorUnits(order.tax_amount || 0, orderCurrency);
        const discountCents = toStripeMinorUnits(order.discount_amount || 0, orderCurrency);
        const effectiveDiscountCents = Math.min(discountCents, subtotalCents);
        const expectedTotalCents = toStripeMinorUnits(order.total_amount, orderCurrency);

        // Verify calculation invariant
        const computedTotal = Math.max(0, subtotalCents - effectiveDiscountCents) + shippingCents + taxCents;
        if (computedTotal !== expectedTotalCents) {
          const err = new Error(`Order calculation invariant failure: components (${computedTotal}) !== total (${expectedTotalCents})`);
          err.statusCode = 400;
          err.errorCode = 'ERR_ORDER_TOTAL_INVARIANT_MISMATCH';
          throw err;
        }

        attemptParams = {
          paymentId,
          idempotencyKey,
          couponId,
          expiresAt: attemptExpiresAt,
          expectedTotalCents,
          effectiveDiscountCents,
          subtotalCents,
          shippingCents,
          taxCents,
        };

        // Pre-persist Payment row in PENDING state
        await tx.payment.create({
          data: {
            id: paymentId,
            orderId: order.id,
            provider: 'STRIPE',
            amount: order.total_amount,
            currency: order.currency,
            paymentStatus: 'PENDING',
            rawProviderResponse: { attemptParams },
          },
        });
      }

      // Pre-extend active reservations
      await tx.inventoryReservation.updateMany({
        where: { orderId: order.id, status: 'ACTIVE' },
        data: { expiresAt: new Date(attemptParams.expiresAt * 1000) },
      });

      return {
        isReused: false,
        paymentId,
        attemptParams,
        order,
        items,
      };
    });

    if (phase1Result.isReused) {
      return {
        sessionId: phase1Result.sessionId,
        sessionUrl: phase1Result.sessionUrl,
      };
    }

    const { paymentId, attemptParams, order, items } = phase1Result;
    const orderCurrency = String(order.currency || 'EUR').trim().toUpperCase();
    const stripeCurrency = orderCurrency.toLowerCase();

    // Step 2: Stripe API Call (External Network)
    let coupon = null;
    if (attemptParams.effectiveDiscountCents > 0) {
      coupon = await stripeService.createOrRetrieveCoupon(
        attemptParams.couponId,
        attemptParams.effectiveDiscountCents,
        order.order_number,
        stripeCurrency
      );
    }

    const line_items = items.map((item) => ({
      price_data: {
        currency: stripeCurrency,
        product_data: {
          name: item.productName.substring(0, 200),
          description: `Size: ${item.size} | Color: ${item.color} | SKU: ${item.sku}`.substring(0, 500),
          images: item.productImage ? [item.productImage] : [],
        },
        unit_amount: toStripeMinorUnits(item.unitPrice, orderCurrency),
      },
      quantity: item.quantity || 1,
    }));

    if (attemptParams.taxCents > 0) {
      line_items.push({
        price_data: {
          currency: stripeCurrency,
          product_data: { name: 'Applicable Duties & Taxes' },
          unit_amount: attemptParams.taxCents,
        },
        quantity: 1,
      });
    }

    const sessionPayload = {
      mode: 'payment',
      ...(orderCurrency === 'PKR' ? { allowed_payment_method_types: ['card'] } : {}),
      client_reference_id: order.id,
      customer_email: order.customer_email,
      expires_at: attemptParams.expiresAt,
      line_items,
      ...(attemptParams.shippingCents > 0
        ? {
            shipping_options: [
              {
                shipping_rate_data: {
                  type: 'fixed_amount',
                  fixed_amount: {
                    amount: attemptParams.shippingCents,
                    currency: stripeCurrency,
                  },
                  display_name: 'Insured Courier Delivery',
                },
              },
            ],
          }
        : {}),
      ...(coupon ? { discounts: [{ coupon: coupon.id }] } : {}),
      metadata: {
        orderId: order.id,
        orderNumber: order.order_number,
        paymentId,
      },
      success_url: customUrls.successUrl || `${env.FRONTEND_URL}/checkout/success?session_id={CHECKOUT_SESSION_ID}&order_number=${order.order_number}&token=${rawAccessToken}`,
      cancel_url: customUrls.cancelUrl || `${env.FRONTEND_URL}/checkout?cancelled=true&order_number=${order.order_number}&token=${rawAccessToken}`,
    };

    let session;
    try {
      session = await stripeService.createCheckoutSession(sessionPayload, attemptParams.idempotencyKey);
    } catch (stripeErr) {
      if (stripeErr.code === 'timeout' || stripeErr.type === 'StripeConnectionError') {
        try {
          session = await stripeService.createCheckoutSession(sessionPayload, attemptParams.idempotencyKey);
        } catch (retryErr) {
          logger.warn('Ambiguous outcome during Stripe checkout session creation. Reservation hold maintained.', { paymentId });
          throw stripeErr;
        }
      } else {
        await this._safeRestoreReservationAfterFailedAttempt(order.id, order.created_at);
        throw stripeErr;
      }
    }

    // Step 3: Phase 2 Database Persistence & Synchronization
    await prisma.$transaction(async (tx) => {
      await tx.payment.update({
        where: { id: paymentId },
        data: {
          providerOrderId: session.id,
          rawProviderResponse: {
            attemptParams,
            session,
          },
        },
      });

      if (session.expires_at) {
        await tx.inventoryReservation.updateMany({
          where: { orderId: order.id, status: 'ACTIVE' },
          data: { expiresAt: new Date(session.expires_at * 1000) },
        });
      }
    });

    return {
      sessionId: session.id,
      sessionUrl: session.url,
    };
  }

  /**
   * Processes incoming Stripe Webhooks with raw signature verification, atomic event claiming,
   * monotonic status protection, delayed asynchronous payment handling, and durable failure quarantine.
   *
   * @param {Buffer|string} rawBody
   * @param {string} signature
   * @returns {Promise<Object>}
   */
  async processStripeWebhookEvent(rawBody, signature) {
    const event = stripeService.constructWebhookEvent(rawBody, signature);
    const eventId = event.id;
    const eventType = event.type;

    // 1. Initial Ingestion / Idempotency Check using existing schema statuses (PENDING, PROCESSED, FAILED)
    let webhookRecord;
    try {
      webhookRecord = await prisma.paymentWebhookEvent.create({
        data: {
          provider: 'STRIPE',
          providerEventId: eventId,
          eventType,
          processingStatus: 'PENDING',
          rawEvent: event,
        },
      });
    } catch (createErr) {
      if (createErr.code === 'P2002') {
        webhookRecord = await prisma.paymentWebhookEvent.findUnique({
          where: {
            provider_providerEventId: {
              provider: 'STRIPE',
              providerEventId: eventId,
            },
          },
        });
      } else {
        throw createErr;
      }
    }

    if (webhookRecord && webhookRecord.processingStatus === 'PROCESSED') {
      logger.info('Duplicate Stripe webhook event already processed; returning idempotent 200', { eventId, eventType });
      return { status: 'already_processed', eventId };
    }

    let postCommitNotification = null;

    try {
      await prisma.$transaction(async (tx) => {
        // Concurrency serialization via row lock on webhook event record
        const lockedRows = await tx.$queryRaw`
          SELECT id, processing_status 
          FROM payment_webhook_events 
          WHERE id = ${webhookRecord.id}::uuid 
          FOR UPDATE
        `;

        if (!lockedRows || lockedRows.length === 0 || lockedRows[0].processing_status === 'PROCESSED') {
          return;
        }

        switch (eventType) {
          case 'checkout.session.completed': {
            const session = event.data?.object;
            const orderId = session.client_reference_id || session.metadata?.orderId;
            const paymentId = session.metadata?.paymentId;
            const paymentStatus = (session.payment_status || '').toLowerCase();
            const currency = (session.currency || '').toUpperCase();
            const amountTotal = session.amount_total;

            if (!orderId) {
              const err = new Error('QUARANTINE_UNKNOWN_ORDER: Missing orderId in session metadata');
              err.isQuarantine = true;
              throw err;
            }

            const targetOrder = await tx.order.findUnique({
              where: { id: orderId },
              include: { items: true },
            });

            if (!targetOrder) {
              const err = new Error(`QUARANTINE_UNKNOWN_ORDER: Target order not found with ID ${orderId}`);
              err.isQuarantine = true;
              throw err;
            }

            // Verify currency and amount match on asynchronous payment success
            const asyncCurrency = (session.currency || '').toUpperCase();
            if (asyncCurrency !== targetOrder.currency.toUpperCase()) {
              const err = new Error(`QUARANTINE_CURRENCY_MISMATCH: expected ${targetOrder.currency}, received ${asyncCurrency}`);
              err.isQuarantine = true;
              throw err;
            }
            const expectedAsyncMinor = toStripeMinorUnits(targetOrder.totalAmount, targetOrder.currency);
            if (session.amount_total !== expectedAsyncMinor) {
              const err = new Error(`QUARANTINE_AMOUNT_MISMATCH: expected ${expectedAsyncMinor} minor units, received ${session.amount_total} minor units`);
              err.isQuarantine = true;
              throw err;
            }

            // Verify currency match
            if (currency !== targetOrder.currency.toUpperCase()) {
              const err = new Error(`QUARANTINE_CURRENCY_MISMATCH: expected ${targetOrder.currency}, received ${currency}`);
              err.isQuarantine = true;
              throw err;
            }

            // Verify amount match
            const expectedCents = toStripeMinorUnits(targetOrder.totalAmount, targetOrder.currency);
            if (amountTotal !== expectedCents) {
              const err = new Error(`QUARANTINE_AMOUNT_MISMATCH: expected ${expectedCents} cents, received ${amountTotal} cents`);
              err.isQuarantine = true;
              throw err;
            }

            // Monotonic state protection: if already PAID, acknowledge idempotently
            if (targetOrder.paymentStatus === 'PAID') {
              logger.info('Order was already paid; acknowledging event idempotently', { orderId });
              break;
            }

            // 1. Resolve exact payment attempt record
            let resolvedPayment = null;
            if (paymentId && typeof tx.payment.findUnique === 'function') {
              resolvedPayment = await tx.payment.findUnique({ where: { id: paymentId } });
              if (!resolvedPayment) {
                const err = new Error(`QUARANTINE_PAYMENT_NOT_FOUND: Payment record not found for paymentId ${paymentId}`);
                err.isQuarantine = true;
                throw err;
              }
              if (resolvedPayment.orderId !== targetOrder.id) {
                const err = new Error(`QUARANTINE_PAYMENT_ORDER_MISMATCH: Payment ${paymentId} belongs to order ${resolvedPayment.orderId}, expected ${targetOrder.id}`);
                err.isQuarantine = true;
                throw err;
              }
              if (resolvedPayment.provider !== 'STRIPE') {
                const err = new Error(`QUARANTINE_PAYMENT_PROVIDER_MISMATCH: Payment ${paymentId} provider is ${resolvedPayment.provider}, expected STRIPE`);
                err.isQuarantine = true;
                throw err;
              }
              // Prevent associating an old session with a newer payment attempt
              if (resolvedPayment.providerOrderId && resolvedPayment.providerOrderId !== session.id) {
                const err = new Error(`QUARANTINE_SESSION_MISMATCH: Payment ${paymentId} already associated with session ${resolvedPayment.providerOrderId}, received ${session.id}`);
                err.isQuarantine = true;
                throw err;
              }

              // If providerOrderId is null on this pending attempt (session creation response was lost),
              // update the exact existing row with providerOrderId: session.id
              if (!resolvedPayment.providerOrderId && typeof tx.payment.update === 'function') {
                resolvedPayment = await tx.payment.update({
                  where: { id: resolvedPayment.id },
                  data: { providerOrderId: session.id },
                });
              }
            } else if (typeof tx.payment.findFirst === 'function') {
              // Fallback lookup by exact session ID
              resolvedPayment = await tx.payment.findFirst({
                where: { provider: 'STRIPE', providerOrderId: session.id },
              });
              if (resolvedPayment && resolvedPayment.orderId !== targetOrder.id) {
                const err = new Error(`QUARANTINE_PAYMENT_ORDER_MISMATCH: Payment ${resolvedPayment.id} does not match order ${targetOrder.id}`);
                err.isQuarantine = true;
                throw err;
              }
            }

            const paymentIntentId = typeof session.payment_intent === 'string'
              ? session.payment_intent
              : session.payment_intent?.id || null;

            if (paymentStatus === 'paid') {
              if (resolvedPayment && typeof tx.payment.update === 'function') {
                await tx.payment.update({
                  where: { id: resolvedPayment.id },
                  data: {
                    paymentStatus: 'PAID',
                    providerCaptureId: paymentIntentId,
                    paidAt: new Date(),
                    rawProviderResponse: session,
                  },
                });
              } else if (typeof tx.payment.upsert === 'function') {
                await tx.payment.upsert({
                  where: {
                    provider_providerOrderId: {
                      provider: 'STRIPE',
                      providerOrderId: session.id,
                    },
                  },
                  update: {
                    paymentStatus: 'PAID',
                    providerCaptureId: paymentIntentId,
                    paidAt: new Date(),
                    rawProviderResponse: session,
                  },
                  create: {
                    ...(paymentId ? { id: paymentId } : {}),
                    orderId: targetOrder.id,
                    provider: 'STRIPE',
                    providerOrderId: session.id,
                    providerCaptureId: paymentIntentId,
                    amount: targetOrder.totalAmount,
                    currency: targetOrder.currency,
                    paymentStatus: 'PAID',
                    paidAt: new Date(),
                    rawProviderResponse: session,
                  },
                });
              } else if (typeof tx.payment.create === 'function') {
                await tx.payment.create({
                  data: {
                    ...(paymentId ? { id: paymentId } : {}),
                    orderId: targetOrder.id,
                    provider: 'STRIPE',
                    providerOrderId: session.id,
                    providerCaptureId: paymentIntentId,
                    amount: targetOrder.totalAmount,
                    currency: targetOrder.currency,
                    paymentStatus: 'PAID',
                    paidAt: new Date(),
                    rawProviderResponse: session,
                  },
                });
              }

              // Safe row-locked inventory consumption
              const inventoryResult = await inventoryService.consumeReservations(tx, targetOrder.id, targetOrder.items);
              const isReallocated = !inventoryResult.success && inventoryResult.reason === 'INVENTORY_REALLOCATED';
              const newOrderStatus = isReallocated ? 'PROCESSING' : 'CONFIRMED';
              const historyNote = isReallocated
                ? `[ALERT] Payment captured successfully via Stripe (${session.id}), but inventory was reallocated to another customer during expired holding period. Flagged for manual concierge allocation or refund.`
                : `Payment captured successfully via Stripe Checkout (Session: ${session.id}, Intent: ${paymentIntentId || 'N/A'}).`;

              await tx.order.update({
                where: { id: targetOrder.id },
                data: {
                  paymentStatus: 'PAID',
                  orderStatus: newOrderStatus,
                  customerNotes: isReallocated
                    ? (targetOrder.customerNotes ? `${targetOrder.customerNotes} | ` : '') + '[INVENTORY_REALLOCATED_ACTION_REQUIRED]'
                    : targetOrder.customerNotes,
                },
              });

              await tx.orderStatusHistory.create({
                data: {
                  orderId: targetOrder.id,
                  previousStatus: targetOrder.orderStatus,
                  newStatus: newOrderStatus,
                  changedBy: 'stripe_webhook',
                  note: historyNote,
                },
              });

              postCommitNotification = {
                order: {
                  ...targetOrder,
                  paymentStatus: 'PAID',
                  orderStatus: newOrderStatus,
                },
                eventType: 'STRIPE_PAYMENT_SUCCESS',
              };
            } else {
              // Delayed asynchronous payment (session complete but payment_status === 'unpaid')
              // Keep orderStatus PENDING; do NOT initiate fulfillment
              if (resolvedPayment && typeof tx.payment.update === 'function') {
                await tx.payment.update({
                  where: { id: resolvedPayment.id },
                  data: {
                    paymentStatus: 'PENDING',
                    rawProviderResponse: session,
                  },
                });
              } else if (typeof tx.payment.upsert === 'function') {
                await tx.payment.upsert({
                  where: {
                    provider_providerOrderId: {
                      provider: 'STRIPE',
                      providerOrderId: session.id,
                    },
                  },
                  update: {
                    paymentStatus: 'PENDING',
                    rawProviderResponse: session,
                  },
                  create: {
                    ...(paymentId ? { id: paymentId } : {}),
                    orderId: targetOrder.id,
                    provider: 'STRIPE',
                    providerOrderId: session.id,
                    amount: targetOrder.totalAmount,
                    currency: targetOrder.currency,
                    paymentStatus: 'PENDING',
                    rawProviderResponse: session,
                  },
                });
              } else if (typeof tx.payment.create === 'function') {
                await tx.payment.create({
                  data: {
                    ...(paymentId ? { id: paymentId } : {}),
                    orderId: targetOrder.id,
                    provider: 'STRIPE',
                    providerOrderId: session.id,
                    amount: targetOrder.totalAmount,
                    currency: targetOrder.currency,
                    paymentStatus: 'PENDING',
                    rawProviderResponse: session,
                  },
                });
              }

              // Extend reservation hold to 7 calendar days
              const asyncHoldExpiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
              await tx.inventoryReservation.updateMany({
                where: { orderId: targetOrder.id, status: 'ACTIVE' },
                data: { expiresAt: asyncHoldExpiry },
              });

              await tx.orderStatusHistory.create({
                data: {
                  orderId: targetOrder.id,
                  previousStatus: targetOrder.orderStatus,
                  newStatus: targetOrder.orderStatus,
                  changedBy: 'stripe_webhook',
                  note: `Awaiting asynchronous payment clearance via ${session.payment_method_types?.[0] || 'bank_transfer'}. Hold extended for 7 calendar days.`,
                },
              });
            }
            break;
          }

          case 'checkout.session.async_payment_succeeded': {
            const session = event.data?.object;
            const orderId = session.client_reference_id || session.metadata?.orderId;
            const sessionId = session.id;
            const paymentIntentId = typeof session.payment_intent === 'string'
              ? session.payment_intent
              : session.payment_intent?.id || null;

            if (!orderId || !sessionId) {
              const err = new Error('QUARANTINE_INVALID_PAYLOAD: Missing orderId or sessionId');
              err.isQuarantine = true;
              throw err;
            }

            const targetOrder = await tx.order.findUnique({
              where: { id: orderId },
              include: { items: true },
            });

            if (!targetOrder) {
              const err = new Error(`QUARANTINE_UNKNOWN_ORDER: Target order not found with ID ${orderId}`);
              err.isQuarantine = true;
              throw err;
            }

            // Verify currency and amount match on asynchronous payment success
            const asyncCurrency = (session.currency || '').toUpperCase();
            if (asyncCurrency !== targetOrder.currency.toUpperCase()) {
              const err = new Error(`QUARANTINE_CURRENCY_MISMATCH: expected ${targetOrder.currency}, received ${asyncCurrency}`);
              err.isQuarantine = true;
              throw err;
            }
            const expectedAsyncMinor = toStripeMinorUnits(targetOrder.totalAmount, targetOrder.currency);
            if (session.amount_total !== expectedAsyncMinor) {
              const err = new Error(`QUARANTINE_AMOUNT_MISMATCH: expected ${expectedAsyncMinor} minor units, received ${session.amount_total} minor units`);
              err.isQuarantine = true;
              throw err;
            }

            // Resolve exact payment record for this session
            const targetPayment = await tx.payment.findFirst({
              where: {
                provider: 'STRIPE',
                providerOrderId: sessionId,
              },
            });

            if (!targetPayment) {
              const err = new Error(`QUARANTINE_PAYMENT_NOT_FOUND: No Stripe payment found for session ${sessionId}`);
              err.isQuarantine = true;
              throw err;
            }

            if (targetPayment.orderId !== targetOrder.id) {
              const err = new Error(`QUARANTINE_PAYMENT_ORDER_MISMATCH: Payment ${targetPayment.id} does not belong to order ${targetOrder.id}`);
              err.isQuarantine = true;
              throw err;
            }

            // Monotonic protection: If this payment is already marked PAID, acknowledge idempotently
            if (targetPayment.paymentStatus === 'PAID') {
              logger.info('Payment was already marked PAID; acknowledging event idempotently', { paymentId: targetPayment.id, sessionId });
              break;
            }

            // Update ONLY the exact payment row
            await tx.payment.update({
              where: { id: targetPayment.id },
              data: {
                paymentStatus: 'PAID',
                providerCaptureId: paymentIntentId,
                paidAt: new Date(),
                rawProviderResponse: session,
              },
            });

            if (targetOrder.paymentStatus !== 'PAID') {
              const inventoryResult = await inventoryService.consumeReservations(tx, targetOrder.id, targetOrder.items);
              const isReallocated = !inventoryResult.success && inventoryResult.reason === 'INVENTORY_REALLOCATED';
              const newOrderStatus = isReallocated ? 'PROCESSING' : 'CONFIRMED';
              const historyNote = isReallocated
                ? `[ALERT] Asynchronous payment cleared via Stripe (${sessionId}), but inventory was reallocated. Flagged for concierge allocation or refund.`
                : `Asynchronous payment cleared successfully via Stripe (Session: ${sessionId}).`;

              await tx.order.update({
                where: { id: targetOrder.id },
                data: {
                  paymentStatus: 'PAID',
                  orderStatus: newOrderStatus,
                  customerNotes: isReallocated
                    ? (targetOrder.customerNotes ? `${targetOrder.customerNotes} | ` : '') + '[INVENTORY_REALLOCATED_ACTION_REQUIRED]'
                    : targetOrder.customerNotes,
                },
              });

              await tx.orderStatusHistory.create({
                data: {
                  orderId: targetOrder.id,
                  previousStatus: targetOrder.orderStatus,
                  newStatus: newOrderStatus,
                  changedBy: 'stripe_webhook',
                  note: historyNote,
                },
              });

              postCommitNotification = {
                order: {
                  ...targetOrder,
                  paymentStatus: 'PAID',
                  orderStatus: newOrderStatus,
                },
                eventType: 'STRIPE_PAYMENT_SUCCESS',
              };
            }
            break;
          }

          case 'checkout.session.async_payment_failed': {
            const session = event.data?.object;
            const orderId = session.client_reference_id || session.metadata?.orderId;
            const sessionId = session.id;

            if (!orderId || !sessionId) {
              const err = new Error('QUARANTINE_INVALID_PAYLOAD: Missing orderId or sessionId');
              err.isQuarantine = true;
              throw err;
            }

            const targetOrder = await tx.order.findUnique({ where: { id: orderId } });
            if (!targetOrder) {
              const err = new Error(`QUARANTINE_UNKNOWN_ORDER: Target order not found with ID ${orderId}`);
              err.isQuarantine = true;
              throw err;
            }

            // Resolve exact payment record for this session
            const targetPayment = await tx.payment.findFirst({
              where: {
                provider: 'STRIPE',
                providerOrderId: sessionId,
              },
            });

            if (!targetPayment) {
              const err = new Error(`QUARANTINE_PAYMENT_NOT_FOUND: No Stripe payment found for session ${sessionId}`);
              err.isQuarantine = true;
              throw err;
            }

            if (targetPayment.orderId !== targetOrder.id) {
              const err = new Error(`QUARANTINE_PAYMENT_ORDER_MISMATCH: Payment ${targetPayment.id} does not belong to order ${targetOrder.id}`);
              err.isQuarantine = true;
              throw err;
            }

            // Monotonic protection: If payment was already PAID, ignore out-of-order failure
            if (targetPayment.paymentStatus === 'PAID') {
              logger.info('Payment was already marked PAID; ignoring out-of-order async failure', { paymentId: targetPayment.id, sessionId });
              break;
            }

            // Update ONLY the exact payment row
            await tx.payment.update({
              where: { id: targetPayment.id },
              data: {
                paymentStatus: 'FAILED',
                failureReason: 'ASYNC_PAYMENT_FAILED',
              },
            });

            // Check if another valid active payment attempt exists for this order
            const otherActivePayment = await tx.payment.findFirst({
              where: {
                orderId: targetOrder.id,
                provider: 'STRIPE',
                paymentStatus: 'PENDING',
                NOT: { id: targetPayment.id },
              },
            });

            // Only cancel order and release inventory if no other active attempt exists and order is not already PAID
            if (targetOrder.paymentStatus !== 'PAID') {
              if (!otherActivePayment) {
                await inventoryService.releaseReservations(tx, targetOrder.id);

                if (targetOrder.orderStatus === 'PENDING') {
                  await tx.order.update({
                    where: { id: targetOrder.id },
                    data: {
                      paymentStatus: 'FAILED',
                      orderStatus: 'CANCELLED',
                    },
                  });

                  await tx.orderStatusHistory.create({
                    data: {
                      orderId: targetOrder.id,
                      previousStatus: targetOrder.orderStatus,
                      newStatus: 'CANCELLED',
                      changedBy: 'stripe_webhook',
                      note: `Asynchronous payment failed for session ${sessionId}: bank debit rejected. Order cancelled.`,
                    },
                  });

                  postCommitNotification = {
                    order: {
                      ...targetOrder,
                      paymentStatus: 'FAILED',
                      orderStatus: 'CANCELLED',
                    },
                    eventType: 'STRIPE_PAYMENT_FAILED',
                  };
                }
              } else {
                logger.info('Asynchronous payment failed for session, but order has another active payment attempt; preserving order and reservation', {
                  orderId: targetOrder.id,
                  failedSessionId: sessionId,
                  activePaymentId: otherActivePayment.id,
                });
              }
            }
            break;
          }

          case 'checkout.session.expired': {
            const session = event.data?.object;
            const orderId = session.client_reference_id || session.metadata?.orderId;
            const sessionId = session.id;

            if (orderId && sessionId) {
              const targetOrder = await tx.order.findUnique({ where: { id: orderId } });
              if (targetOrder && targetOrder.paymentStatus !== 'PAID') {
                // 1. Only cancel the payment associated with this exact session
                await tx.payment.updateMany({
                  where: {
                    orderId: targetOrder.id,
                    provider: 'STRIPE',
                    providerOrderId: sessionId,
                    paymentStatus: 'PENDING',
                  },
                  data: { paymentStatus: 'CANCELLED' },
                });

                // 2. Check if another valid active Stripe payment attempt exists for this order
                const otherActivePayment = await tx.payment.findFirst({
                  where: {
                    orderId: targetOrder.id,
                    provider: 'STRIPE',
                    paymentStatus: 'PENDING',
                    NOT: { providerOrderId: sessionId },
                  },
                });

                // 3. Only cancel order and release reservations if NO other active payment attempt exists
                if (!otherActivePayment) {
                  await inventoryService.releaseReservations(tx, targetOrder.id);

                  if (targetOrder.orderStatus === 'PENDING') {
                    await tx.order.update({
                      where: { id: targetOrder.id },
                      data: { orderStatus: 'CANCELLED' },
                    });

                    await tx.orderStatusHistory.create({
                      data: {
                        orderId: targetOrder.id,
                        previousStatus: targetOrder.orderStatus,
                        newStatus: 'CANCELLED',
                        changedBy: 'stripe_webhook',
                        note: `Stripe Checkout Session ${sessionId} expired without payment.`,
                      },
                    });
                  }
                } else {
                  logger.info('Stripe Checkout Session expired, but order has another active payment attempt; preserving order and reservation', {
                    orderId: targetOrder.id,
                    expiredSessionId: sessionId,
                    activePaymentId: otherActivePayment.id,
                  });
                }
              }
            }
            break;
          }

          case 'payment_intent.payment_failed': {
            const intent = event.data?.object;
            const failureMessage = intent.last_payment_error?.message || 'Payment attempt failed';

            await tx.payment.updateMany({
              where: {
                provider: 'STRIPE',
                providerCaptureId: intent.id,
                paymentStatus: 'PENDING',
              },
              data: {
                failureReason: failureMessage,
              },
            });
            // Do NOT release reservations or cancel order while checkout session is still active
            break;
          }

          default:
            logger.info(`Unhandled Stripe webhook event type: ${eventType}`);
            break;
        }

        await tx.paymentWebhookEvent.update({
          where: { id: webhookRecord.id },
          data: {
            processingStatus: 'PROCESSED',
            processedAt: new Date(),
          },
        });
      });

      // Non-blocking, idempotent post-commit Stripe payment email dispatch
      if (postCommitNotification?.order) {
        try {
          if (postCommitNotification.eventType === 'STRIPE_PAYMENT_FAILED') {
            await EmailService.sendPaymentFailureNotification(
              postCommitNotification.order,
              postCommitNotification.eventType
            );
          } else {
            await EmailService.sendPaymentNotification(
              postCommitNotification.order,
              postCommitNotification.eventType
            );
          }
        } catch (emailErr) {
          logger.warn('Non-fatal: Failed to send Stripe payment notification email', { error: emailErr.message });
        }
      }

      return { status: 'processed', eventId };
    } catch (processErr) {
      // Rollback survival: update payment_webhook_events in isolated call
      try {
        if (prisma.paymentWebhookEvent && typeof prisma.paymentWebhookEvent.update === 'function') {
          await prisma.paymentWebhookEvent.update({
            where: { id: webhookRecord.id },
            data: {
              processingStatus: 'FAILED',
              errorMessage: processErr.message,
            },
          });
        }
      } catch (dErr) {
        logger.error('Could not persist webhook failure status', { error: dErr.message });
      }

      if (processErr.isQuarantine) {
        logger.error('CRITICAL: Webhook event quarantined due to discrepancy', { eventId, error: processErr.message });
        return { status: 'quarantined', eventId, reason: processErr.message };
      }

      logger.error('Failed to process Stripe webhook event', { eventId, error: processErr.message });
      throw processErr;
    }
  }
}

export const paymentService = new PaymentService();
