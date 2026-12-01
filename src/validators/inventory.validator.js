import { z } from 'zod';

export const adjustStockSchema = z.object({
  productId: z.string().uuid('Valid productId UUID is required'),
  variantId: z.string().uuid('Invalid variantId UUID').optional().nullable(),
  mode: z.enum(['SET', 'DELTA']).default('SET'),
  quantity: z.coerce.number().int('Quantity must be an integer'),
  lowStockThreshold: z.coerce.number().int().min(0).optional(),
  note: z.string().max(500).optional().default(''),
});

export const restockOrderSchema = z.object({
  note: z.string().max(500).optional().default(''),
  items: z
    .array(
      z.object({
        productId: z.string().uuid('Valid productId UUID is required'),
        variantId: z.string().uuid('Invalid variantId UUID').optional().nullable(),
        quantity: z.coerce.number().int('Quantity must be a positive integer').min(1),
      })
    )
    .optional(),
});
