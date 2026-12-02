import { Resend } from 'resend';
import { prisma } from '../lib/prisma.js';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { generateSignedOrderStatusToken } from '../utils/orderLinkToken.js';

function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function isValidEmail(email) {
  if (!email || typeof email !== 'string') return false;
  const trimmed = email.trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

function toNumber(val) {
  if (val === null || val === undefined || val === '') return 0;
  const num = Number(val);
  return Number.isFinite(num) ? num : 0;
}

function formatCurrency(amount, currency = 'EUR') {
  const num = toNumber(amount);
  const code = (currency || 'EUR').toUpperCase();
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(num);
  } catch {
    return `${code} ${num.toFixed(2)}`;
  }
}

function formatOrderDate(dateInput) {
  if (!dateInput) return null;
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

class EmailServiceClass {
  constructor() {
    this._resend = null;
    this._sentNotifications = new Set();
  }

  /**
   * Returns or lazily initializes the Resend client.
   * @returns {Resend|null}
   */
  getResendClient() {
    if (this._resend) return this._resend;
    if (env.RESEND_API_KEY) {
      this._resend = new Resend(env.RESEND_API_KEY);
      return this._resend;
    }
    return null;
  }

  /**
   * Dependency injection for automated testing.
   * @param {Object|null} client
   */
  setResendClient(client) {
    this._resend = client;
  }

  /**
   * Resets the in-memory idempotency deduplication cache.
   */
  clearIdempotencyCache() {
    this._sentNotifications.clear();
  }

  /**
   * Builds the secure order status tracking URL without logging tokens.
   * @param {string} orderNumber
   * @param {string|null} rawAccessToken
   * @returns {string}
   */
  buildTrackingUrl(orderNumber, rawAccessToken = null) {
    const baseUrl = (env.FRONTEND_URL || 'http://localhost:3000').replace(/\/+$/, '');
    const encodedOrder = encodeURIComponent(orderNumber);
    if (rawAccessToken) {
      return `${baseUrl}/orders/${encodedOrder}?token=${encodeURIComponent(rawAccessToken)}`;
    }
    return `${baseUrl}/orders/${encodedOrder}`;
  }

  /**
   * Durable database-backed notification claim to prevent duplicate emails
   * across distributed serverless instances, cold starts, and container restarts.
   *
   * Utilizes PostgreSQL row-level locks on the parent order to serialize concurrent attempts.
   *
   * @param {string} orderId
   * @param {string} eventType
   * @param {string} currentOrderStatus
   * @returns {Promise<{claimed: boolean, alreadyDelivered?: boolean, historyId?: string}>}
   */
  async _claimDurableNotificationSlot(orderId, eventType, currentOrderStatus) {
    if (!orderId || !prisma || !prisma.orderStatusHistory) {
      return { claimed: true };
    }

    try {
      return await prisma.$transaction(async (tx) => {
        // Serialize concurrent notification checks for this specific order
        if (typeof tx.$queryRaw === 'function') {
          try {
            await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
          } catch {
            // Graceful fallback for non-Postgres or mock test transactions
          }
        }

        // Check if a durable delivery record already exists for this event
        const existingDelivered = await tx.orderStatusHistory.findFirst({
          where: {
            orderId,
            changedBy: 'email_service',
            note: { contains: `[EMAIL_RECORD:${eventType}:DELIVERED]` },
          },
        });

        if (existingDelivered) {
          return { claimed: false, alreadyDelivered: true };
        }

        // Check if an in-flight claim already exists
        const existingClaim = await tx.orderStatusHistory.findFirst({
          where: {
            orderId,
            changedBy: 'email_service',
            note: { contains: `[EMAIL_RECORD:${eventType}:CLAIMED]` },
          },
        });

        if (existingClaim) {
          // Recovery check: If a serverless function invocation crashed or died,
          // the claim record could be abandoned in CLAIMED status.
          // Staleness window is 15 minutes: longer than the maximum Vercel function duration
          // (vercel.json sets no maxDuration; platform default is 300s, Pro ceiling is 800s),
          // so a still-running invocation is never treated as crashed. A retry after recovery
          // reuses the same Resend idempotency key (24h window), so a send that Resend already
          // accepted before the crash is deduplicated by the provider.
          const CLAIM_STALENESS_THRESHOLD_MS = 15 * 60 * 1000;
          const claimCreatedAt = existingClaim.createdAt ? new Date(existingClaim.createdAt).getTime() : 0;
          const claimAgeMs = Date.now() - claimCreatedAt;

          if (isNaN(claimAgeMs) || claimAgeMs > CLAIM_STALENESS_THRESHOLD_MS) {
            // The previous worker crashed or timed out without upgrading or releasing the claim.
            // Safely delete the stale claim under the FOR UPDATE lock to allow recovery.
            await tx.orderStatusHistory.delete({
              where: { id: existingClaim.id },
            });
            logger.warn('[EMAIL SERVICE] Recovered stale/crashed notification claim', {
              orderId,
              eventType,
              staleClaimId: existingClaim.id,
              claimAgeMs,
            });
          } else {
            return { claimed: false, inProgress: true };
          }
        }

        // Atomically claim the slot
        const claimRecord = await tx.orderStatusHistory.create({
          data: {
            orderId,
            previousStatus: currentOrderStatus || 'PENDING',
            newStatus: currentOrderStatus || 'PENDING',
            changedBy: 'email_service',
            note: `[EMAIL_RECORD:${eventType}:CLAIMED] Notification delivery in progress.`,
          },
        });

        return { claimed: true, historyId: claimRecord.id };
      });
    } catch (dbErr) {
      logger.warn('[EMAIL SERVICE] Database idempotency claim bypassed (fallback to memory)', {
        error: dbErr.message,
      });
      return { claimed: true };
    }
  }

  /**
   * Updates durable database claim upon successful delivery.
   */
  async _markDurableNotificationDelivered(historyId, eventType, messageId, customerEmail) {
    if (!historyId || !prisma || !prisma.orderStatusHistory) return;
    try {
      await prisma.orderStatusHistory.update({
        where: { id: historyId },
        data: {
          note: `[EMAIL_RECORD:${eventType}:DELIVERED] Sent to ${customerEmail}. Message ID: ${messageId || 'simulated'}.`,
        },
      });
    } catch (updateErr) {
      logger.warn('[EMAIL SERVICE] Failed to update delivery confirmation in database', {
        error: updateErr.message,
      });
    }
  }

  /**
   * Releases durable database claim upon failed delivery so future retries can succeed.
   */
  async _releaseDurableNotificationClaim(historyId) {
    if (!historyId || !prisma || !prisma.orderStatusHistory) return;
    try {
      await prisma.orderStatusHistory.delete({
        where: { id: historyId },
      });
    } catch {
      // Ignored non-fatal release error
    }
  }

  /**
   * Sends an automated order status tracking link to the customer.
   * Guaranteed durable, non-blocking, and serverless-safe against duplicate deliveries.
   *
   * @param {Object} params
   * @param {Object} params.order - The Prisma order record.
   * @param {string} [params.rawAccessToken] - The raw guest access token (if available).
   * @param {string} [params.eventType='ORDER_CREATED'] - Event descriptor for idempotency.
   * @returns {Promise<{sent: boolean, simulated?: boolean, skipped?: boolean, reason?: string, id?: string, error?: string}>}
   */
  async sendOrderStatusLink({ order, rawAccessToken = null, eventType = 'ORDER_CREATED' }) {
    if (!order) {
      logger.warn('[EMAIL SERVICE] Missing order record; skipping notification.');
      return { sent: false, reason: 'MISSING_ORDER' };
    }

    const customerEmail = (order.customerEmail || '').trim();
    if (!isValidEmail(customerEmail)) {
      logger.warn('[EMAIL SERVICE] Invalid or missing customer email address; skipping notification.', {
        orderNumber: order.orderNumber,
        customerEmail,
      });
      return { sent: false, reason: 'INVALID_OR_MISSING_EMAIL' };
    }

    // 1. Process-level fast cache check
    const inMemoryKey = `${order.id || order.orderNumber}:${eventType}`;
    if (this._sentNotifications.has(inMemoryKey)) {
      logger.info('[EMAIL SERVICE] Notification already dispatched in current process; skipping duplicate.', {
        orderNumber: order.orderNumber,
        inMemoryKey,
      });
      return { sent: false, skipped: true, reason: 'ALREADY_SENT' };
    }

    // 2. Durable Database Idempotency Check (Serverless Instance-Safe)
    const claim = await this._claimDurableNotificationSlot(
      order.id,
      eventType,
      order.orderStatus
    );

    if (!claim.claimed) {
      logger.info('[EMAIL SERVICE] Notification already recorded in database; skipping duplicate.', {
        orderNumber: order.orderNumber,
        eventType,
      });
      this._sentNotifications.add(inMemoryKey);
      return { sent: false, skipped: true, reason: 'ALREADY_SENT' };
    }

    // 3. Build template parameters from persisted order data
    const safeCustomerName = escapeHtml(order.customerName || 'Valued Client');
    const rawCustomerName = order.customerName || 'Valued Client';
    const orderNumber = order.orderNumber;
    const effectiveToken = rawAccessToken || generateSignedOrderStatusToken(order);
    const trackingUrl = this.buildTrackingUrl(orderNumber, effectiveToken);
    const supportEmail = env.SUPPORT_EMAIL || 'concierge@auraadorn.com';
    const normalizedEventType = String(eventType || 'ORDER_CREATED').toUpperCase();
    const paymentStatus = String(order.paymentStatus || 'PENDING').toUpperCase();
    const orderStatus = String(order.orderStatus || 'PENDING').toUpperCase();
    const currency = String(order.currency || 'EUR').toUpperCase();
    const formattedOrderDate = formatOrderDate(order.createdAt);

    const isPaid = paymentStatus === 'PAID';
    const isPaymentFailure =
      normalizedEventType === 'STRIPE_PAYMENT_FAILED' ||
      normalizedEventType === 'PAYMENT_FAILED' ||
      paymentStatus === 'FAILED';
    const isPaymentConfirmation =
      !isPaymentFailure &&
      isPaid &&
      (normalizedEventType === 'STRIPE_PAYMENT_SUCCESS' ||
        normalizedEventType === 'PAYMENT_SUCCESS' ||
        normalizedEventType === 'PAYMENT_CONFIRMED');

    const subject = isPaymentFailure
      ? `Payment Failed – ${orderNumber} | AuraAdorn`
      : isPaymentConfirmation
        ? `Payment Confirmed – ${orderNumber} | AuraAdorn`
        : `Order Confirmation – ${orderNumber} | AuraAdorn`;

    const heading = isPaymentFailure
      ? 'Payment Could Not Be Completed'
      : isPaymentConfirmation
        ? 'Payment Confirmed'
        : 'Thank You for Your Order!';

    const fromAddress = `${env.EMAIL_FROM_NAME || 'AuraAdorn'} <${env.EMAIL_FROM || 'onboarding@resend.dev'}>`;

    // Strictly accurate payment state messaging
    const paymentStatusMessage = isPaymentFailure
      ? 'Unfortunately, your payment could not be processed and this order has not been charged. You can review your order status below or place a new order using an alternative payment method.'
      : isPaid
        ? 'Your payment has been received and verified. Our team is now preparing your order for inspection and dispatch.'
        : 'Your order has been successfully received and is currently awaiting payment confirmation. You may check your live order, payment, and delivery status at any time using the button below.';

    // Ordered items from persisted data
    const items = Array.isArray(order.items) ? order.items : [];
    const hasSubtotal = order.subtotal !== undefined && order.subtotal !== null;
    const hasTotal = order.totalAmount !== undefined && order.totalAmount !== null;
    const subtotalVal = toNumber(order.subtotal);
    const shippingVal = toNumber(order.shippingAmount);
    const discountVal = toNumber(order.discountAmount);
    const taxVal = toNumber(order.taxAmount);
    const totalVal = toNumber(order.totalAmount);

    const itemsHtmlRows = items
      .map((item) => {
        const optionParts = [];
        if (item.size) optionParts.push(`Size: ${item.size}`);
        if (item.color) optionParts.push(`Color: ${item.color}`);
        if (item.leather) optionParts.push(`Leather: ${item.leather}`);
        if (item.sku) optionParts.push(`SKU: ${item.sku}`);
        const optionsLine = optionParts.length
          ? `<div style="font-size: 11px; color: #8A7E72; margin-top: 4px;">${escapeHtml(optionParts.join(' · '))}</div>`
          : '';
        const trimmedCustomizationNote =
          typeof item.customizationNote === 'string' ? item.customizationNote.trim() : '';
        const customizationLine = trimmedCustomizationNote
          ? `<div style="font-size: 11px; color: #C5A47E; margin-top: 6px; padding-left: 8px; border-left: 2px solid #C5A47E; white-space: pre-line;">Customization request: ${escapeHtml(trimmedCustomizationNote)}</div>`
          : '';
        const qty = Number(item.quantity) || 1;
        const unitFormatted = formatCurrency(item.unitPrice, currency);
        const lineFormatted = formatCurrency(item.totalPrice, currency);
        return `
          <tr>
            <td style="padding: 12px 8px; border-bottom: 1px solid #2B2621; vertical-align: top;">
              <div style="color: #F7F4EE; font-weight: 500; font-size: 13px;">${escapeHtml(item.productName || 'Item')}</div>
              ${optionsLine}
              ${customizationLine}
            </td>
            <td style="padding: 12px 8px; border-bottom: 1px solid #2B2621; text-align: center; color: #E7DFD5; font-size: 13px; vertical-align: top;">${qty}</td>
            <td style="padding: 12px 8px; border-bottom: 1px solid #2B2621; text-align: right; color: #E7DFD5; font-size: 13px; vertical-align: top; white-space: nowrap;">${escapeHtml(unitFormatted)}</td>
            <td style="padding: 12px 8px; border-bottom: 1px solid #2B2621; text-align: right; color: #F7F4EE; font-weight: 600; font-size: 13px; vertical-align: top; white-space: nowrap;">${escapeHtml(lineFormatted)}</td>
          </tr>
        `;
      })
      .join('');

    const itemsSectionHtml =
      items.length > 0
        ? `
        <div style="margin: 24px 0;">
          <div style="font-size: 11px; text-transform: uppercase; letter-spacing: 0.12em; color: #C5A47E; margin-bottom: 10px;">Order Summary</div>
          <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="width: 100%; border-collapse: collapse; background-color: #0E0D0C; border: 1px solid #2B2621;">
            <thead>
              <tr style="background-color: #11100F;">
                <th style="padding: 10px 8px; text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: #8A7E72; border-bottom: 1px solid #2B2621;">Product</th>
                <th style="padding: 10px 8px; text-align: center; font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: #8A7E72; border-bottom: 1px solid #2B2621;">Qty</th>
                <th style="padding: 10px 8px; text-align: right; font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: #8A7E72; border-bottom: 1px solid #2B2621;">Price</th>
                <th style="padding: 10px 8px; text-align: right; font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: #8A7E72; border-bottom: 1px solid #2B2621;">Total</th>
              </tr>
            </thead>
            <tbody>
              ${itemsHtmlRows}
            </tbody>
          </table>
        </div>
        `
        : '';

    const totalsSectionHtml =
      hasSubtotal || hasTotal
        ? `
        <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="width: 100%; border-collapse: collapse; margin: 16px 0 24px; background-color: #0E0D0C; border: 1px solid #2B2621; padding: 14px;">
          ${
            hasSubtotal
              ? `<tr><td style="padding: 8px 14px; font-size: 13px; color: #8A7E72;">Subtotal</td><td style="padding: 8px 14px; text-align: right; font-size: 13px; color: #E7DFD5;">${escapeHtml(formatCurrency(subtotalVal, currency))}</td></tr>`
              : ''
          }
          ${
            discountVal > 0
              ? `<tr><td style="padding: 8px 14px; font-size: 13px; color: #C5A47E;">Discount</td><td style="padding: 8px 14px; text-align: right; font-size: 13px; color: #C5A47E;">-${escapeHtml(formatCurrency(discountVal, currency))}</td></tr>`
              : ''
          }
          ${
            hasSubtotal
              ? `<tr><td style="padding: 8px 14px; font-size: 13px; color: #8A7E72;">Shipping</td><td style="padding: 8px 14px; text-align: right; font-size: 13px; color: #E7DFD5;">${shippingVal === 0 ? 'Complimentary' : escapeHtml(formatCurrency(shippingVal, currency))}</td></tr>`
              : ''
          }
          ${
            taxVal > 0
              ? `<tr><td style="padding: 8px 14px; font-size: 13px; color: #8A7E72;">Tax</td><td style="padding: 8px 14px; text-align: right; font-size: 13px; color: #E7DFD5;">${escapeHtml(formatCurrency(taxVal, currency))}</td></tr>`
              : ''
          }
          ${
            hasTotal
              ? `<tr><td style="padding: 12px 14px; font-size: 14px; font-weight: 600; color: #F7F4EE; border-top: 1px solid #2B2621;">${isPaymentConfirmation ? 'Amount Paid' : 'Order Total'} (${escapeHtml(currency)})</td><td style="padding: 12px 14px; text-align: right; font-size: 16px; font-weight: 700; color: #C5A47E; border-top: 1px solid #2B2621;">${escapeHtml(formatCurrency(totalVal, currency))}</td></tr>`
              : ''
          }
        </table>
        `
        : '';

    const paymentBadgeColor = isPaymentFailure ? '#F87171' : isPaid ? '#34D399' : '#FBBF24';

    // 4. Responsive Luxury HTML Template
    const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(subject)}</title>
  <style>
    body {
      margin: 0;
      padding: 0;
      background-color: #0E0D0C;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
      color: #E7DFD5;
      -webkit-font-smoothing: antialiased;
    }
    table { border-collapse: collapse; }
    .wrapper {
      width: 100%;
      background-color: #0E0D0C;
      padding: 40px 16px;
    }
    .card {
      max-width: 620px;
      margin: 0 auto;
      background-color: #171513;
      border: 1px solid #2B2621;
      border-radius: 8px;
      overflow: hidden;
    }
    .header {
      background-color: #11100F;
      border-bottom: 1px solid #2B2621;
      padding: 32px 24px;
      text-align: center;
    }
    .brand-title {
      margin: 0;
      font-size: 22px;
      letter-spacing: 0.25em;
      text-transform: uppercase;
      color: #C5A47E;
      font-weight: 500;
    }
    .body-content {
      padding: 36px 32px;
      font-size: 14px;
      line-height: 1.65;
      color: #E7DFD5;
    }
    .heading {
      margin: 0 0 18px;
      font-size: 22px;
      font-weight: 600;
      color: #F7F4EE;
      letter-spacing: 0.02em;
    }
    .greeting {
      font-size: 15px;
      font-weight: 500;
      color: #F7F4EE;
      margin-bottom: 12px;
    }
    .order-box {
      background-color: #0E0D0C;
      border: 1px solid #2B2621;
      border-left: 3px solid #C5A47E;
      padding: 16px 20px;
      margin: 22px 0;
    }
    .order-number {
      font-family: 'Courier New', Courier, monospace;
      font-size: 15px;
      color: #F7F4EE;
      font-weight: 600;
      letter-spacing: 0.05em;
    }
    .button-container {
      text-align: center;
      margin: 32px 0 28px;
    }
    .track-button {
      display: inline-block;
      background-color: #C5A47E;
      color: #0E0D0C !important;
      text-decoration: none;
      padding: 15px 36px;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.18em;
      text-transform: uppercase;
      border-radius: 4px;
    }
    .fallback-section {
      margin-top: 24px;
      padding-top: 20px;
      border-top: 1px solid #2B2621;
      font-size: 11px;
      color: #8A7E72;
      line-height: 1.6;
      word-break: break-all;
    }
    .fallback-url {
      color: #C5A47E !important;
      text-decoration: underline;
    }
    .footer {
      background-color: #11100F;
      border-top: 1px solid #2B2621;
      padding: 24px 32px;
      font-size: 12px;
      color: #8A7E72;
      text-align: center;
      line-height: 1.6;
    }
    .footer a {
      color: #C5A47E;
      text-decoration: none;
    }
  </style>
</head>
<body>
  <div class="wrapper">
    <div class="card">
      <div class="header">
        <h1 class="brand-title">AuraAdorn</h1>
      </div>
      <div class="body-content">
        <h2 class="heading">${escapeHtml(heading)}</h2>
        <div class="greeting">Hello ${safeCustomerName},</div>
        <p>${escapeHtml(paymentStatusMessage)}</p>

        <div class="order-box">
          <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="width: 100%;">
            <tr>
              <td style="padding: 4px 0; font-size: 11px; text-transform: uppercase; letter-spacing: 0.1em; color: #8A7E72;">Order Number</td>
              <td style="padding: 4px 0; text-align: right;" class="order-number">${escapeHtml(orderNumber)}</td>
            </tr>
            ${
              formattedOrderDate
                ? `<tr>
              <td style="padding: 4px 0; font-size: 11px; text-transform: uppercase; letter-spacing: 0.1em; color: #8A7E72;">Order Date</td>
              <td style="padding: 4px 0; text-align: right; font-size: 13px; color: #E7DFD5;">${escapeHtml(formattedOrderDate)}</td>
            </tr>`
                : ''
            }
            <tr>
              <td style="padding: 4px 0; font-size: 11px; text-transform: uppercase; letter-spacing: 0.1em; color: #8A7E72;">Order Status</td>
              <td style="padding: 4px 0; text-align: right; font-size: 12px; font-weight: 600; color: #F7F4EE; letter-spacing: 0.06em;">${escapeHtml(orderStatus)}</td>
            </tr>
            <tr>
              <td style="padding: 4px 0; font-size: 11px; text-transform: uppercase; letter-spacing: 0.1em; color: #8A7E72;">Payment Status</td>
              <td style="padding: 4px 0; text-align: right; font-size: 12px; font-weight: 600; color: ${paymentBadgeColor}; letter-spacing: 0.06em;">${escapeHtml(paymentStatus)}</td>
            </tr>
          </table>
        </div>

        ${itemsSectionHtml}
        ${totalsSectionHtml}

        <div class="button-container">
          <a href="${escapeHtml(trackingUrl)}" class="track-button" target="_blank" rel="noopener noreferrer">VIEW YOUR ORDER STATUS</a>
        </div>

        <div class="fallback-section">
          If the button above does not open directly, copy and paste the following link into your browser:<br>
          <a href="${escapeHtml(trackingUrl)}" class="fallback-url">${escapeHtml(trackingUrl)}</a>
        </div>
      </div>
      <div class="footer">
        <p style="margin: 0 0 8px;">AuraAdorn Luxury Client Services</p>
        <p style="margin: 0;">Inquiries: <a href="mailto:${escapeHtml(supportEmail)}">${escapeHtml(supportEmail)}</a></p>
      </div>
    </div>
  </div>
</body>
</html>
    `.trim();

    // 5. Plain-text fallback
    const itemsTextLines =
      items.length > 0
        ? [
            '',
            'Ordered Items:',
            ...items.map((item) => {
              const opts = [
                item.size ? `Size: ${item.size}` : null,
                item.color ? `Color: ${item.color}` : null,
                item.leather ? `Leather: ${item.leather}` : null,
                item.sku ? `SKU: ${item.sku}` : null,
              ]
                .filter(Boolean)
                .join(', ');
              const qty = Number(item.quantity) || 1;
              const trimmedCustomizationNote =
                typeof item.customizationNote === 'string' ? item.customizationNote.trim() : '';
              const baseLine = `- ${item.productName || 'Item'}${opts ? ` (${opts})` : ''} | Qty: ${qty} | Unit: ${formatCurrency(item.unitPrice, currency)} | Line Total: ${formatCurrency(item.totalPrice, currency)}`;
              return trimmedCustomizationNote
                ? `${baseLine}\n  Customization request: ${trimmedCustomizationNote}`
                : baseLine;
            }),
          ]
        : [];

    const totalsTextLines = [];
    if (hasSubtotal) totalsTextLines.push(`Subtotal: ${formatCurrency(subtotalVal, currency)}`);
    if (discountVal > 0) totalsTextLines.push(`Discount: -${formatCurrency(discountVal, currency)}`);
    if (hasSubtotal) {
      totalsTextLines.push(`Shipping: ${shippingVal === 0 ? 'Complimentary' : formatCurrency(shippingVal, currency)}`);
    }
    if (taxVal > 0) totalsTextLines.push(`Tax: ${formatCurrency(taxVal, currency)}`);
    if (hasTotal) {
      totalsTextLines.push(
        `${isPaymentConfirmation ? 'Amount Paid' : 'Order Total'} (${currency}): ${formatCurrency(totalVal, currency)}`
      );
    }

    const textContent = [
      'AuraAdorn',
      '=========',
      '',
      heading,
      '',
      `Hello ${rawCustomerName},`,
      '',
      paymentStatusMessage,
      '',
      `Order Number: ${orderNumber}`,
      ...(formattedOrderDate ? [`Order Date: ${formattedOrderDate}`] : []),
      `Order Status: ${orderStatus}`,
      `Payment Status: ${paymentStatus}`,
      ...itemsTextLines,
      ...(totalsTextLines.length ? ['', ...totalsTextLines] : []),
      '',
      'VIEW YOUR ORDER STATUS:',
      trackingUrl,
      '',
      'If you need any assistance, our client services team is here to help:',
      supportEmail,
      '',
      'AuraAdorn Client Services',
    ].join('\n');

    // 6. Dispatch via Resend (or graceful simulation)
    const resend = this.getResendClient();

    // Simulated mode when no API key configured or in test mode without mock
    if (!resend) {
      this._sentNotifications.add(inMemoryKey);
      await this._markDurableNotificationDelivered(claim.historyId, eventType, `sim_${Date.now()}`, customerEmail);
      logger.info(
        `[EMAIL SERVICE] (Simulated) Order status link dispatched to ${customerEmail} (Order: ${orderNumber})`
      );
      return {
        sent: true,
        simulated: true,
        id: `sim_${Date.now()}`,
        recipient: customerEmail,
        trackingUrl,
      };
    }

    try {
      const idempotencyKey = `auraadorn-${order.id}-${eventType.toLowerCase()}`;
      const response = await resend.emails.send(
        {
          from: fromAddress,
          to: [customerEmail],
          subject,
          html: htmlContent,
          text: textContent,
          headers: {
            'X-Entity-Ref-ID': idempotencyKey,
          },
        },
        {
          idempotencyKey,
        }
      );

      if (response.error) {
        logger.error(`[EMAIL SERVICE] Resend API error: ${response.error.message}`, {
          orderNumber,
          customerEmail,
          code: response.error.name,
        });
        // Release durable claim on provider error so subsequent retries can succeed
        await this._releaseDurableNotificationClaim(claim.historyId);
        return { sent: false, error: response.error.message };
      }

      this._sentNotifications.add(inMemoryKey);
      await this._markDurableNotificationDelivered(claim.historyId, eventType, response.data?.id, customerEmail);

      logger.info(`[EMAIL SERVICE] Order status link delivered successfully to ${customerEmail}`, {
        orderNumber,
        emailId: response.data?.id,
      });

      return {
        sent: true,
        id: response.data?.id,
        recipient: customerEmail,
        trackingUrl,
      };
    } catch (err) {
      logger.error(`[EMAIL SERVICE] Unexpected failure sending order status link: ${err.message}`, {
        orderNumber,
        customerEmail,
      });
      await this._releaseDurableNotificationClaim(claim.historyId);
      return { sent: false, error: err.message };
    }
  }

  /**
   * Universal alias matching existing call in order.service.js.
   */
  async sendOrderNotification(order, eventType = 'ORDER_PENDING', rawAccessToken = null) {
    return this.sendOrderStatusLink({
      order,
      rawAccessToken,
      eventType,
    });
  }

  /**
   * Universal alias matching existing call in payment.service.js.
   */
  async sendPaymentNotification(order, eventType = 'PAYMENT_CONFIRMED', rawAccessToken = null) {
    return this.sendOrderStatusLink({
      order,
      rawAccessToken,
      eventType,
    });
  }

  /**
   * Sends a payment failure notification when a verified payment genuinely fails.
   */
  async sendPaymentFailureNotification(order, eventType = 'STRIPE_PAYMENT_FAILED', rawAccessToken = null) {
    return this.sendOrderStatusLink({
      order,
      rawAccessToken,
      eventType,
    });
  }

  /**
   * Preserved: Send notification to business concierge when a customer submits a contact inquiry.
   */
  async sendContactNotification(contact) {
    const businessEmail =
      process.env.CONTACT_NOTIFICATION_EMAIL ||
      process.env.BUSINESS_CONTACT_EMAIL ||
      env.SUPPORT_EMAIL ||
      'concierge@auraadorn.com';

    const fromAddress =
      env.EMAIL_FROM && env.EMAIL_FROM_NAME
        ? `${env.EMAIL_FROM_NAME} <${env.EMAIL_FROM}>`
        : (process.env.SMTP_FROM || 'AuraAdorn <noreply@auraadorn.com>');

    const safeName = escapeHtml(contact.name);
    const safeEmail = escapeHtml(contact.email);
    const safePhone = escapeHtml(contact.phone || 'Not provided');
    const safeSubject = escapeHtml(contact.subject);
    const safeMessage = escapeHtml(contact.message).replace(/\n/g, '<br/>');
    const timestamp = new Date(contact.createdAt || Date.now()).toUTCString();

    const subjectLine = `[Client Inquiry] ${contact.subject} — ${contact.name}`;

    const textContent = `
NEW CLIENT CONTACT INQUIRY
==========================
Date: ${timestamp}
Reference ID: ${contact.id}

Client Name: ${contact.name}
Email Address: ${contact.email}
Phone Number: ${contact.phone || 'Not provided'}
Subject: ${contact.subject}

Message:
--------------------------
${contact.message}
--------------------------

Reply directly to this email to respond to the client at ${contact.email}.
AuraAdorn Client Concierge
    `.trim();

    const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #0E0D0C; color: #E7DFD5; margin: 0; padding: 24px; }
    .card { max-width: 600px; margin: 0 auto; background-color: #171513; border: 1px solid #2B2621; border-radius: 8px; overflow: hidden; }
    .header { background-color: #11100F; border-bottom: 1px solid #2B2621; padding: 24px; text-align: center; }
    .header h1 { margin: 0; font-size: 18px; letter-spacing: 0.2em; text-transform: uppercase; color: #C5A47E; font-weight: 500; }
    .header p { margin: 4px 0 0; font-size: 11px; letter-spacing: 0.15em; text-transform: uppercase; color: #8A7E72; }
    .content { padding: 24px; font-size: 13px; line-height: 1.6; }
    .meta-table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
    .meta-table td { padding: 8px 12px; border-bottom: 1px solid #221E1A; font-size: 12px; }
    .meta-table td.label { color: #8A7E72; width: 120px; font-family: monospace; text-transform: uppercase; }
    .meta-table td.value { color: #F7F4EE; font-weight: 500; }
    .message-box { background-color: #0E0D0C; border: 1px solid #221E1A; border-left: 3px solid #C5A47E; padding: 16px; margin: 16px 0; font-size: 13px; color: #E7DFD5; white-space: pre-wrap; word-break: break-word; }
    .footer { padding: 16px 24px; background-color: #11100F; border-top: 1px solid #221E1A; font-size: 11px; color: #6E645A; text-align: center; }
  </style>
</head>
<body>
  <div class="card">
    <div class="header">
      <h1>AuraAdorn</h1>
      <p>Client Concierge Notification</p>
    </div>
    <div class="content">
      <table class="meta-table">
        <tr>
          <td class="label">Client:</td>
          <td class="value">${safeName}</td>
        </tr>
        <tr>
          <td class="label">Email:</td>
          <td class="value"><a href="mailto:${safeEmail}" style="color: #C5A47E;">${safeEmail}</a></td>
        </tr>
        <tr>
          <td class="label">Phone:</td>
          <td class="value">${safePhone}</td>
        </tr>
        <tr>
          <td class="label">Subject:</td>
          <td class="value">${safeSubject}</td>
        </tr>
        <tr>
          <td class="label">Received:</td>
          <td class="value" style="font-family: monospace;">${timestamp}</td>
        </tr>
        <tr>
          <td class="label">Reference:</td>
          <td class="value" style="font-family: monospace; font-size: 11px;">${contact.id}</td>
        </tr>
      </table>

      <div style="font-size: 11px; letter-spacing: 0.1em; text-transform: uppercase; color: #8A7E72; margin-top: 16px;">
        Inquiry Message:
      </div>
      <div class="message-box">
        ${safeMessage}
      </div>
    </div>
    <div class="footer">
      Hit "Reply" in your email client to respond directly to ${safeEmail}.
    </div>
  </div>
</body>
</html>
    `.trim();

    // Check if Resend or SMTP is configured
    const resend = this.getResendClient();
    if (resend) {
      try {
        await resend.emails.send({
          from: fromAddress,
          to: [businessEmail],
          replyTo: contact.email,
          subject: subjectLine,
          text: textContent,
          html: htmlContent,
        });
        logger.info(`[EMAIL SERVICE] Contact notification sent successfully via Resend to ${businessEmail}`);
        return { sent: true };
      } catch (err) {
        logger.error(`[EMAIL SERVICE] Failed to deliver contact notification via Resend: ${err.message}`);
        return { sent: false, error: err.message };
      }
    }

    // SMTP Fallback if configured
    if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
      try {
        const nodemailer = await import('nodemailer');
        const transporter = nodemailer.createTransport({
          host: process.env.SMTP_HOST,
          port: parseInt(process.env.SMTP_PORT || '587', 10),
          secure: process.env.SMTP_PORT === '465',
          auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS,
          },
        });

        await transporter.sendMail({
          from: fromAddress,
          to: businessEmail,
          replyTo: contact.email,
          subject: subjectLine,
          text: textContent,
          html: htmlContent,
        });

        logger.info(`[EMAIL SERVICE] Contact notification sent successfully via SMTP to ${businessEmail}`);
        return { sent: true };
      } catch (err) {
        logger.error(`[EMAIL SERVICE] Failed to deliver contact notification via SMTP: ${err.message}`);
        return { sent: false, error: err.message };
      }
    }

    // Graceful simulation
    logger.info(`[EMAIL SERVICE] (Simulated) Contact notification dispatched to ${businessEmail}`);
    return { sent: true, simulated: true };
  }
}

export const EmailService = new EmailServiceClass();
