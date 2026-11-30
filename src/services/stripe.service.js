import Stripe from 'stripe';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

class StripeService {
  constructor() {
    this._stripeClient = null;
  }

  /**
   * Lazily initializes and returns the Stripe SDK client.
   * Uses pinned API version 2026-09-30.endive as specified for stripe-node v23.
   * @returns {Stripe}
   */
  getClient() {
    if (this._stripeClient) {
      return this._stripeClient;
    }

    const secretKey = env.STRIPE_SECRET_KEY;
    if (!secretKey) {
      const err = new Error('Stripe secret key is not configured.');
      err.statusCode = 503;
      err.errorCode = 'ERR_PAYMENT_UNAVAILABLE';
      throw err;
    }

    this._stripeClient = new Stripe(secretKey, {
      apiVersion: '2026-09-30.endive',
    });

    return this._stripeClient;
  }

  /**
   * Creates a Stripe Checkout Session with a deterministic idempotency key.
   *
   * @param {Object} sessionParams
   * @param {string} idempotencyKey
   * @returns {Promise<Stripe.Checkout.Session>}
   */
  async createCheckoutSession(sessionParams, idempotencyKey) {
    const stripe = this.getClient();
    return await stripe.checkout.sessions.create(sessionParams, {
      idempotencyKey,
    });
  }

  /**
   * Retrieves a live Checkout Session by its Stripe session ID.
   *
   * @param {string} sessionId
   * @returns {Promise<Stripe.Checkout.Session>}
   */
  async retrieveSession(sessionId) {
    const stripe = this.getClient();
    return await stripe.checkout.sessions.retrieve(sessionId, {
      expand: ['payment_intent'],
    });
  }

  /**
   * Idempotently creates or validates an existing single-use amount-off coupon.
   * Ensures the coupon reduces only the subtotal and cannot be reused improperly.
   *
   * @param {string} couponId
   * @param {number} discountCents
   * @param {string} orderNumber
   * @returns {Promise<Stripe.Coupon>}
   */
  async createOrRetrieveCoupon(couponId, discountCents, orderNumber) {
    const stripe = this.getClient();

    try {
      return await stripe.coupons.create(
        {
          id: couponId,
          amount_off: discountCents,
          currency: 'eur',
          duration: 'once',
          max_redemptions: 1,
          name: `Order Savings (${orderNumber})`,
        },
        { idempotencyKey: `coupon-${couponId}` }
      );
    } catch (err) {
      if (err.code === 'resource_already_exists' || err.message?.includes('already exists')) {
        const existingCoupon = await stripe.coupons.retrieve(couponId);

        const isMatching =
          existingCoupon.amount_off === discountCents &&
          (existingCoupon.currency || '').toLowerCase() === 'eur' &&
          existingCoupon.duration === 'once' &&
          existingCoupon.max_redemptions === 1 &&
          existingCoupon.valid === true;

        if (!isMatching) {
          logger.error('Coupon validation mismatch for existing coupon', {
            couponId,
            expected: { discountCents, currency: 'eur' },
            received: {
              amount_off: existingCoupon.amount_off,
              currency: existingCoupon.currency,
              valid: existingCoupon.valid,
            },
          });
          const validationErr = new Error(
            `Security Discrepancy: Existing coupon ${couponId} does not match expected discount parameters.`
          );
          validationErr.statusCode = 400;
          validationErr.errorCode = 'ERR_COUPON_VALIDATION_FAILED';
          throw validationErr;
        }

        return existingCoupon;
      }

      throw err;
    }
  }

  /**
   * Verifies incoming webhook signature using the raw request buffer.
   *
   * @param {Buffer|string} rawBody
   * @param {string} signature
   * @returns {Stripe.Event}
   */
  constructWebhookEvent(rawBody, signature) {
    const webhookSecret = env.STRIPE_WEBHOOK_SECRET;
    if (!webhookSecret) {
      const err = new Error('Stripe webhook secret is not configured.');
      err.statusCode = 500;
      err.errorCode = 'ERR_STRIPE_WEBHOOK_SECRET_MISSING';
      throw err;
    }

    if (!signature) {
      const err = new Error('Missing stripe-signature header.');
      err.statusCode = 400;
      err.errorCode = 'ERR_MISSING_WEBHOOK_SIGNATURE';
      throw err;
    }

    const stripe = this.getClient();
    return stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
  }
}

export const stripeService = new StripeService();
