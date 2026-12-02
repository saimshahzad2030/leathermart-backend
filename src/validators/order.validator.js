import { z } from 'zod';

export const customizationNoteSchema = z
  .string({ invalid_type_error: 'Customization note must be a plain-text string.' })
  .transform((val) => val.replace(/\0/g, '').replace(/\r\n/g, '\n').trim())
  .refine((val) => val.length <= 1000, {
    message: 'Customization note cannot exceed 1,000 characters.',
  })
  .transform((val) => (val.length > 0 ? val : null))
  .optional()
  .nullable();

export const checkoutItemSchema = z.object({
  productId: z.string().uuid('Invalid Product ID'),
  variantId: z.string().uuid('Invalid Variant ID').optional().nullable(),
  size: z.string().trim().max(50).optional().nullable(),
  color: z.string().trim().max(50).optional().nullable(),
  quantity: z.coerce
    .number()
    .int('Quantity must be a whole number.')
    .min(1, 'Quantity must be at least 1.')
    .default(1),
  customizationNote: customizationNoteSchema,
});

export const shippingAddressSchema = z.object({
  firstName: z.string().min(1, 'First name is required'),
  lastName: z.string().min(1, 'Last name is required'),
  street: z.string().min(3, 'Street address is required'),
  apartment: z.string().optional().nullable(),
  city: z.string().min(2, 'City is required'),
  state: z.string().optional().nullable(),
  postalCode: z.string().min(2, 'Postal code is required'),
  country: z.string().min(2, 'Country is required'),
  countryCode: z.string().length(2, 'Two-letter ISO country code required').optional(),
});

export const createCheckoutOrderSchema = z.object({
  customerEmail: z.string().email('Valid customer email is required'),
  customerName: z.string().min(2, 'Customer name is required'),
  customerPhone: z.string().optional().nullable(),
  market: z.enum(['PK', 'IT', 'GLOBAL']).default('GLOBAL'),
  shippingAddress: shippingAddressSchema,
  billingAddress: shippingAddressSchema.optional().nullable(),
  customerNotes: z.string().max(1000).optional().nullable(),
  items: z.array(checkoutItemSchema).min(1, 'At least one item is required in cart'),
});

export const updateOrderStatusSchema = z.object({
  status: z.enum([
    'PENDING',
    'CONFIRMED',
    'PROCESSING',
    'SHIPPED',
    'DELIVERED',
    'CANCELLED',
    'REFUNDED',
  ]),
  note: z.string().max(500).optional(),
});
