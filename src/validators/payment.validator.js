import { z } from 'zod';

export const createPayPalOrderSchema = z.object({
  orderId: z.string().uuid('Invalid Order ID'),
});

export const capturePayPalOrderSchema = z.object({
  paypalOrderId: z.string().min(5, 'Valid PayPal Order ID is required'),
});

export const createStripeCheckoutSessionSchema = z.object({
  orderId: z.string().uuid('Invalid Order ID'),
  successUrl: z.string().url('Invalid success URL').optional(),
  cancelUrl: z.string().url('Invalid cancel URL').optional(),
});

