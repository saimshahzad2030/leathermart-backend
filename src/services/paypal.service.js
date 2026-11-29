import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

class PayPalService {
  constructor() {
    this.cachedToken = null;
    this.tokenExpiry = null;
  }

  getBaseUrl() {
    return env.PAYPAL_MODE === 'production'
      ? 'https://api-m.paypal.com'
      : 'https://api-m.sandbox.paypal.com';
  }

  /**
   * Fetches or returns cached OAuth2 client credentials bearer token.
   */
  async getAccessToken() {
    const clientId = env.PAYPAL_CLIENT_ID;
    const clientSecret = env.PAYPAL_CLIENT_SECRET;

    if (!clientId || !clientSecret || env.PAYPAL_PAUSED) {
      const error = new Error('Payment is temporarily unavailable. Please try again later.');
      error.statusCode = 503;
      error.errorCode = 'ERR_PAYMENT_UNAVAILABLE';
      throw error;
    }

    // Return cached token if valid with 60 second buffer
    if (this.cachedToken && this.tokenExpiry && Date.now() < this.tokenExpiry - 60000) {
      return this.cachedToken;
    }

    const auth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    const response = await fetch(`${this.getBaseUrl()}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });

    if (!response.ok) {
      const errText = await response.text();
      logger.error('PayPal OAuth2 token retrieval failed', { status: response.status, error: errText });
      throw new Error(`PayPal OAuth authentication failed: ${response.statusText}`);
    }

    const data = await response.json();
    this.cachedToken = data.access_token;
    this.tokenExpiry = Date.now() + (data.expires_in * 1000);
    return this.cachedToken;
  }

  /**
   * Creates a PayPal v2 order with intent CAPTURE.
   * Explicitly validates currency and rejects PKR.
   *
   * @param {Object} order - Local Order record with items
   * @returns {Promise<Object>} PayPal order creation response
   */
  async createOrder(order) {
    const currency = (order.currency || '').toUpperCase();
    if (currency === 'PKR') {
      const error = new Error('PayPal does not support payments in PKR. Please use EUR or another supported currency.');
      error.statusCode = 400;
      error.errorCode = 'ERR_PAYPAL_UNSUPPORTED_CURRENCY';
      throw error;
    }

    const token = await this.getAccessToken();

    // PayPal breakdown amounts (must match total)
    const itemTotal = Number(order.subtotal).toFixed(2);
    const shipping = Number(order.shippingAmount || 0).toFixed(2);
    const tax = Number(order.taxAmount || 0).toFixed(2);
    const discount = Number(order.discountAmount || 0).toFixed(2);
    const total = Number(order.totalAmount).toFixed(2);

    const items = (order.items || []).map((item) => ({
      name: item.productName.substring(0, 127),
      quantity: String(item.quantity || 1),
      unit_amount: {
        currency_code: currency,
        value: Number(item.unitPrice).toFixed(2),
      },
      sku: item.sku ? item.sku.substring(0, 127) : undefined,
    }));

    const payload = {
      intent: 'CAPTURE',
      purchase_units: [
        {
          reference_id: order.orderNumber,
          custom_id: order.id,
          amount: {
            currency_code: currency,
            value: total,
            breakdown: {
              item_total: { currency_code: currency, value: itemTotal },
              shipping: { currency_code: currency, value: shipping },
              tax_total: { currency_code: currency, value: tax },
              discount: { currency_code: currency, value: discount },
            },
          },
          items,
        },
      ],
      application_context: {
        brand_name: 'AuraAdorn',
        user_action: 'PAY_NOW',
        shipping_preference: 'NO_SHIPPING', // Shipping collected by our store
      },
    };

    const response = await fetch(`${this.getBaseUrl()}/v2/checkout/orders`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'PayPal-Request-Id': `order-${order.id}`,
      },
      body: JSON.stringify(payload),
    });

    const data = await response.json();
    if (!response.ok) {
      logger.error('PayPal Order creation failed', { status: response.status, data });
      const error = new Error(data.message || 'Failed to create PayPal order');
      error.statusCode = response.status;
      error.errorCode = 'ERR_PAYPAL_CREATE_ORDER';
      error.details = data.details;
      throw error;
    }

    return data;
  }

  /**
   * Captures an approved PayPal order.
   * Idempotent: safe against network retries using PayPal-Request-Id.
   *
   * @param {string} paypalOrderId
   * @returns {Promise<Object>} PayPal capture response
   */
  async captureOrder(paypalOrderId) {
    if (!paypalOrderId) {
      throw new Error('PayPal Order ID is required for capture.');
    }

    const token = await this.getAccessToken();

    const response = await fetch(
      `${this.getBaseUrl()}/v2/checkout/orders/${paypalOrderId}/capture`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          'PayPal-Request-Id': `capture-${paypalOrderId}`,
        },
      }
    );

    const data = await response.json();

    // If order was already captured, PayPal may return 422 with ORDER_ALREADY_CAPTURED
    if (!response.ok) {
      if (
        data.details &&
        data.details.some((d) => d.issue === 'ORDER_ALREADY_CAPTURED')
      ) {
        logger.info('PayPal order was already captured', { paypalOrderId });
        // Retrieve order details to get capture info
        return await this.getOrder(paypalOrderId);
      }

      logger.error('PayPal capture failed', { status: response.status, data });
      const error = new Error(data.message || 'Failed to capture PayPal payment');
      error.statusCode = response.status;
      error.errorCode = 'ERR_PAYPAL_CAPTURE_FAILED';
      error.details = data.details;
      throw error;
    }

    return data;
  }

  /**
   * Fetches full order details from PayPal.
   */
  async getOrder(paypalOrderId) {
    const token = await this.getAccessToken();
    const response = await fetch(
      `${this.getBaseUrl()}/v2/checkout/orders/${paypalOrderId}`,
      {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      }
    );

    const data = await response.json();
    if (!response.ok) {
      const error = new Error('Failed to retrieve PayPal order');
      error.statusCode = response.status;
      throw error;
    }
    return data;
  }

  /**
   * Verifies incoming webhook signature.
   * Fails closed in production if PAYPAL_WEBHOOK_ID is missing.
   *
   * @param {Object} headers - Express req.headers
   * @param {Object|string} rawBody - Event body
   * @returns {Promise<boolean>}
   */
  async verifyWebhookSignature(headers, rawBody) {
    const webhookId = env.PAYPAL_WEBHOOK_ID;

    // Strict Fail-Closed Check in production / staging
    if (!webhookId) {
      if (env.isProd) {
        logger.error('CRITICAL: PAYPAL_WEBHOOK_ID is not configured in production environment. Rejecting webhook.');
        return false;
      }
      logger.warn('PAYPAL_WEBHOOK_ID not set. In non-production environments, signature verification cannot proceed.');
      return false;
    }

    const transmissionId = headers['paypal-transmission-id'];
    const transmissionTime = headers['paypal-transmission-time'];
    const certUrl = headers['paypal-cert-url'];
    const authAlgo = headers['paypal-auth-algo'];
    const transmissionSig = headers['paypal-transmission-sig'];

    if (!transmissionId || !transmissionTime || !certUrl || !authAlgo || !transmissionSig) {
      logger.warn('Missing PayPal webhook signature headers.');
      return false;
    }

    try {
      const token = await this.getAccessToken();
      const bodyObj = typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody;

      const payload = {
        transmission_id: transmissionId,
        transmission_time: transmissionTime,
        cert_url: certUrl,
        auth_algo: authAlgo,
        transmission_sig: transmissionSig,
        webhook_id: webhookId,
        webhook_event: bodyObj,
      };

      const response = await fetch(
        `${this.getBaseUrl()}/v1/notifications/verify-webhook-signature`,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        }
      );

      if (!response.ok) {
        logger.error('PayPal webhook verification call failed', { status: response.status });
        return false;
      }

      const verificationData = await response.json();
      return verificationData.verification_status === 'SUCCESS';
    } catch (err) {
      logger.error('Error verifying PayPal webhook signature', { error: err.message });
      return false;
    }
  }
}

export const paypalService = new PayPalService();
