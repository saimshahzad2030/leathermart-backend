import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import { app } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { SettingsService } from '../src/services/settings.service.js';
import { EmailService } from '../src/services/email.service.js';

const PROD_ID = '6e38ea2f-b550-4b4b-bc0c-e1a9416ff9fa';
const OTHER_PROD_ID = '11111111-1111-4111-8111-111111111111';
const VAR_ID = '3df436c0-1907-49f0-9659-882a1372ea5f';
const OTHER_VAR_ID = '22222222-2222-4222-8222-222222222222';
const ORDER_ID = '55555555-5555-4555-8555-555555555555';

const BASE_BODY = {
  customerEmail: 'client@example.com',
  customerName: 'Elena Rossi',
  market: 'GLOBAL',
  shippingAddress: {
    firstName: 'Elena',
    lastName: 'Rossi',
    street: '14 Via Monte Napoleone',
    city: 'Milan',
    postalCode: '20121',
    country: 'Italy',
  },
};

const PRODUCT = {
  id: PROD_ID,
  sku: 'IDAHO-BIKER',
  slug: 'idaho-biker-style-fashion-jacket',
  name: 'Idaho biker-style fashion jacket',
  price: 650,
  salePrice: null,
  isPublished: true,
  isInStock: true,
  stockQuantity: null,
  prices: [{ regionCode: 'GLOBAL', currency: 'EUR', price: 650, salePrice: null, isActive: true }],
  images: [{ url: 'https://cdn.auraadorn.com/idaho.jpg' }],
  variants: [
    {
      id: VAR_ID,
      productId: PROD_ID,
      sku: 'IDAHO-BIKER-STYLE-FASHION-JACKET-48-BLK',
      size: '48 (EU M)',
      color: 'Obsidian Black',
      colorHex: '#11100F',
      inStock: true,
      stockQuantity: null,
    },
  ],
};

describe('Backend Strict Checkout Variant Validation Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    EmailService.clearIdempotencyCache();
    EmailService.setResendClient({
      emails: { send: vi.fn(async () => ({ data: { id: 'msg_var_1' }, error: null })) },
    });

    vi.spyOn(SettingsService, 'getSettings').mockResolvedValue({
      shipping: { freeShippingThreshold: 250, standardShippingCost: 15 },
    });

    vi.spyOn(prisma.product, 'findUnique').mockImplementation(async ({ where }) => {
      if (where.id === PROD_ID) return PRODUCT;
      return null;
    });

    vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
      const tx = {
        $queryRaw: vi.fn(async (strings) => {
          const sql = strings.join('?');
          if (sql.includes('FROM products')) {
            return [{ id: PROD_ID, is_in_stock: true, is_published: true, name: PRODUCT.name, stock_quantity: null }];
          }
          if (sql.includes('FROM product_variants')) {
            return [{
              id: VAR_ID,
              product_id: PROD_ID,
              in_stock: true,
              sku: PRODUCT.variants[0].sku,
              size: PRODUCT.variants[0].size,
              color: PRODUCT.variants[0].color,
              stock_quantity: null,
            }];
          }
          return [];
        }),
        order: {
          create: vi.fn(async ({ data }) => ({
            id: ORDER_ID,
            orderNumber: data.orderNumber,
            customerEmail: data.customerEmail,
            customerName: data.customerName,
            market: data.market,
            currency: data.currency,
            subtotal: data.subtotal,
            shippingAmount: data.shippingAmount,
            taxAmount: data.taxAmount,
            discountAmount: data.discountAmount,
            totalAmount: data.totalAmount,
            orderStatus: data.orderStatus,
            paymentStatus: data.paymentStatus,
            items: (data.items?.create || []).map((it, idx) => ({ id: `oi-${idx}`, ...it })),
          })),
        },
        orderStatusHistory: {
          findFirst: vi.fn(async () => null),
          create: vi.fn(async ({ data }) => ({ id: 'hist-1', ...data })),
          update: vi.fn(async () => ({})),
        },
        inventoryReservation: {
          create: vi.fn(async ({ data }) => ({ id: 'res-1', ...data })),
        },
      };
      return callback(tx);
    });
  });

  it('1. accepts checkout with valid variantId and matching canonical size & color', async () => {
    const res = await request(app)
      .post('/api/v1/orders/checkout')
      .send({
        ...BASE_BODY,
        items: [{ productId: PROD_ID, variantId: VAR_ID, size: 'Medium', color: 'Black', quantity: 1 }],
      });

    expect(res.status).toBe(201);
    expect(res.body.data.order.items[0].variantId).toBe(VAR_ID);
  });

  it('2. rejects checkout without variantId on a variant product (400 ERR_VARIANT_REQUIRED)', async () => {
    const res = await request(app)
      .post('/api/v1/orders/checkout')
      .send({
        ...BASE_BODY,
        items: [{ productId: PROD_ID, size: 'Large', color: 'Black', quantity: 1 }],
      });

    expect(res.status).toBe(400);
    expect(res.body.errorCode).toBe('ERR_VARIANT_REQUIRED');
  });

  it('3. rejects checkout when variantId does not belong to submitted product (400 ERR_VARIANT_PRODUCT_MISMATCH)', async () => {
    const res = await request(app)
      .post('/api/v1/orders/checkout')
      .send({
        ...BASE_BODY,
        items: [{ productId: PROD_ID, variantId: OTHER_VAR_ID, quantity: 1 }],
      });

    expect(res.status).toBe(400);
    expect(res.body.errorCode).toBe('ERR_VARIANT_PRODUCT_MISMATCH');
  });

  it('4. rejects checkout when submitted size or color conflicts with the selected variant (400 ERR_VARIANT_OPTION_MISMATCH)', async () => {
    const wrongSize = await request(app)
      .post('/api/v1/orders/checkout')
      .send({
        ...BASE_BODY,
        items: [{ productId: PROD_ID, variantId: VAR_ID, size: 'Large', color: 'Black', quantity: 1 }],
      });
    expect(wrongSize.status).toBe(400);
    expect(wrongSize.body.errorCode).toBe('ERR_VARIANT_OPTION_MISMATCH');

    const wrongColor = await request(app)
      .post('/api/v1/orders/checkout')
      .send({
        ...BASE_BODY,
        items: [{ productId: PROD_ID, variantId: VAR_ID, size: 'Medium', color: 'Burgundy', quantity: 1 }],
      });
    expect(wrongColor.status).toBe(400);
    expect(wrongColor.body.errorCode).toBe('ERR_VARIANT_OPTION_MISMATCH');
  });
});
