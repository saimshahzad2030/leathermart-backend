import { prisma } from '../lib/prisma.js';
import { paypalService } from './paypal.service.js';
import { inventoryService } from './inventory.service.js';
import { orderService } from './order.service.js';
import { EmailService } from './email.service.js';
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
}

export const paymentService = new PaymentService();
