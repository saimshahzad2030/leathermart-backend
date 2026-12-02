import { paymentService } from '../services/payment.service.js';
import { ApiResponse } from '../utils/apiResponse.js';
import { HTTP_STATUS } from '../config/constants.js';
import { env } from '../config/env.js';

export const PaymentController = {
  /**
   * Public: Create PayPal v2 order session for a pending order.
   * Requires guest access token via header 'x-order-token' or body 'accessToken'.
   * POST /api/v1/payments/paypal/create-order
   */
  async createPayPalOrder(req, res, next) {
    try {
      const { orderId } = req.body;
      const rawAccessToken =
        req.headers['x-order-token'] ||
        req.body.accessToken ||
        req.query.token ||
        req.headers.authorization?.replace(/^Bearer\s+/i, '');

      if (!rawAccessToken) {
        return ApiResponse.error(res, {
          message: 'Order access token is required via x-order-token header to authorize payment.',
          errorCode: 'ERR_UNAUTHORIZED_PAYMENT',
          statusCode: HTTP_STATUS.UNAUTHORIZED,
        });
      }

      // Controlled unavailable response when PayPal is paused or unconfigured
      if (env.PAYPAL_PAUSED || !env.isPayPalConfigured) {
        return ApiResponse.error(res, {
          message: 'Payment is temporarily unavailable. Please try again later.',
          errorCode: 'ERR_PAYMENT_UNAVAILABLE',
          statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
        });
      }

      const result = await paymentService.createPayPalOrder(orderId, rawAccessToken);
      return ApiResponse.success(res, {
        data: result,
        message: 'PayPal payment session initiated successfully.',
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * Public: Authoritative server-side capture of PayPal payment.
   * Requires guest access token via header 'x-order-token' or body 'accessToken'.
   * POST /api/v1/payments/paypal/capture-order
   */
  async capturePayPalOrder(req, res, next) {
    try {
      const { paypalOrderId } = req.body;
      const rawAccessToken =
        req.headers['x-order-token'] ||
        req.body.accessToken ||
        req.query.token ||
        req.headers.authorization?.replace(/^Bearer\s+/i, '');

      // Controlled unavailable response when PayPal is paused or unconfigured
      if (env.PAYPAL_PAUSED || !env.isPayPalConfigured) {
        return ApiResponse.error(res, {
          message: 'Payment is temporarily unavailable. Please try again later.',
          errorCode: 'ERR_PAYMENT_UNAVAILABLE',
          statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
        });
      }

      const result = await paymentService.capturePayPalOrder(paypalOrderId, rawAccessToken);
      return ApiResponse.success(res, {
        data: result,
        message: result.alreadyCaptured
          ? 'Payment was already processed successfully.'
          : 'Payment captured and order confirmed successfully.',
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * PayPal Webhook Handler.
   * POST /api/v1/payments/paypal/webhook
   */
  async handleWebhook(req, res, next) {
    try {
      // Controlled unavailable response when PayPal is paused or unconfigured
      if (env.PAYPAL_PAUSED || !env.isPayPalConfigured) {
        return ApiResponse.error(res, {
          message: 'Payment is temporarily unavailable. Please try again later.',
          errorCode: 'ERR_PAYMENT_UNAVAILABLE',
          statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
        });
      }

      const result = await paymentService.processWebhookEvent(req.headers, req.body);
      return ApiResponse.success(res, {
        data: result,
        message: 'Webhook event processed.',
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * Public: Create Stripe Checkout Session for an order.
   * POST /api/v1/payments/stripe/create-checkout-session
   */
  async createStripeCheckoutSession(req, res, next) {
    try {
      const { orderId, successUrl, cancelUrl } = req.body;
      const rawAccessToken =
        req.headers['x-order-token'] ||
        req.body.accessToken ||
        req.query.token ||
        req.headers.authorization?.replace(/^Bearer\s+/i, '');

      if (!rawAccessToken) {
        return ApiResponse.error(res, {
          message: 'Order access token is required via x-order-token header to authorize payment.',
          errorCode: 'ERR_UNAUTHORIZED_PAYMENT',
          statusCode: HTTP_STATUS.UNAUTHORIZED,
        });
      }

      // Controlled unavailable response when Stripe is disabled or unconfigured
      if (!env.STRIPE_ENABLED || !env.isStripeConfigured) {
        return ApiResponse.error(res, {
          message: 'Payment is temporarily unavailable. Please try again later.',
          errorCode: 'ERR_PAYMENT_UNAVAILABLE',
          statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
        });
      }

      const result = await paymentService.createStripeCheckoutSession(orderId, rawAccessToken, {
        successUrl,
        cancelUrl,
      });

      return ApiResponse.success(res, {
        data: result,
        message: 'Stripe checkout session created successfully.',
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * Stripe Webhook Handler.
   * POST /api/v1/payments/stripe/webhook
   */
  async handleStripeWebhook(req, res, next) {
    try {
      // Controlled unavailable response when Stripe is disabled or unconfigured
      if (!env.STRIPE_ENABLED || !env.isStripeConfigured) {
        return ApiResponse.error(res, {
          message: 'Payment is temporarily unavailable. Please try again later.',
          errorCode: 'ERR_PAYMENT_UNAVAILABLE',
          statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
        });
      }

      const rawBody = req.rawBody || req.body;
      const signature = req.headers['stripe-signature'];

      const result = await paymentService.processStripeWebhookEvent(rawBody, signature);
      return res.status(200).json({ received: true, ...result });
    } catch (err) {
      next(err);
    }
  },
};
