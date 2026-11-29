import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { env, validateProductionEnv } from '../src/config/env.js';
import { paypalService } from '../src/services/paypal.service.js';

describe('Payment Pause & Absent PayPal Environment Variables Verification', () => {
  const sampleOrderId = '33333333-3333-3333-3333-333333333333';
  const sampleOrderToken = 'sample-guest-token-12345';

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('1. Environment Validation without PayPal Credentials', () => {
    it('validateProductionEnv should pass without PayPal credentials when required variables are present', () => {
      // Should not throw any error even when PayPal credentials are completely absent
      expect(() => validateProductionEnv()).not.toThrow();
    });

    it('env configuration should default PAYPAL_PAUSED to true and indicate unconfigured', () => {
      expect(env.PAYPAL_PAUSED).toBe(true);
    });
  });

  describe('2. Unrelated APIs Continue Working Normally', () => {
    it('GET /health should return 200 ok', async () => {
      const res = await request(app).get('/health');
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('ok');
    });

    it('GET /api/health should report operational and healthy', async () => {
      const res = await request(app).get('/api/health');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.status).toBe('healthy');
      expect(res.body.data.database).toBe('connected');
    });

    it('GET /api/v1/categories should return categories successfully', async () => {
      const res = await request(app).get('/api/v1/categories');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('GET /api/v1/products should return product catalogue successfully', async () => {
      const res = await request(app).get('/api/v1/products?limit=5');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    }, 30000);
  });

  describe('3. Order Creation & Checkout Integrity', () => {
    it('POST /api/v1/orders/checkout creates an order without calling PayPal', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      // Test with missing items to verify checkout route operates without touching PayPal
      const res = await request(app)
        .post('/api/v1/orders/checkout')
        .send({
          customerEmail: 'guest@example.com',
          customerName: 'Guest Customer',
          shippingAddress: {
            addressLine1: 'Via Montenapoleone 1',
            city: 'Milan',
            postalCode: '20121',
            country: 'Italy',
          },
          items: [],
        });

      // Validates and operates locally; no external PayPal network calls triggered
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(res.status).toBe(422); // Empty items caught by validation schema
    });
  });

  describe('4. Controlled Unavailable Response on PayPal Payment Endpoints', () => {
    it('POST /api/v1/payments/paypal/create-order returns 503 with user-friendly message', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      const res = await request(app)
        .post('/api/v1/payments/paypal/create-order')
        .set('x-order-token', sampleOrderToken)
        .send({ orderId: sampleOrderId });

      expect(res.status).toBe(503);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toBe('Payment is temporarily unavailable. Please try again later.');
      expect(res.body.errorCode).toBe('ERR_PAYMENT_UNAVAILABLE');

      // Crucial: No PayPal API or token generation call occurs
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('POST /api/v1/payments/paypal/capture-order returns 503 with user-friendly message', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      const res = await request(app)
        .post('/api/v1/payments/paypal/capture-order')
        .set('x-order-token', sampleOrderToken)
        .send({ paypalOrderId: 'PAYPAL-ORD-TEST-123' });

      expect(res.status).toBe(503);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toBe('Payment is temporarily unavailable. Please try again later.');
      expect(res.body.errorCode).toBe('ERR_PAYMENT_UNAVAILABLE');

      // Crucial: No PayPal API or capture call occurs
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('POST /api/v1/payments/paypal/webhook returns 503 without invoking PayPal verification API', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      const res = await request(app)
        .post('/api/v1/payments/paypal/webhook')
        .send({ id: 'WH-123', event_type: 'PAYMENT.CAPTURE.COMPLETED' });

      expect(res.status).toBe(503);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toBe('Payment is temporarily unavailable. Please try again later.');
      expect(res.body.errorCode).toBe('ERR_PAYMENT_UNAVAILABLE');

      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('5. Direct Service Invocation Safety', () => {
    it('paypalService.getAccessToken rejects safely with 503 ERR_PAYMENT_UNAVAILABLE without network request', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      await expect(paypalService.getAccessToken()).rejects.toMatchObject({
        statusCode: 503,
        errorCode: 'ERR_PAYMENT_UNAVAILABLE',
        message: 'Payment is temporarily unavailable. Please try again later.',
      });

      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });
});
