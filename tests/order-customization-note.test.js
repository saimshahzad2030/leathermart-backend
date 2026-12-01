import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import { app } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { SettingsService } from '../src/services/settings.service.js';
import { EmailService } from '../src/services/email.service.js';
import { orderService, normalizeCustomizationNote } from '../src/services/order.service.js';
import { createCheckoutOrderSchema } from '../src/validators/order.validator.js';

const PROD_A_ID = '11111111-1111-4111-8111-111111111111';
const VAR_A_ID = '22222222-2222-4222-8222-222222222222';
const PROD_B_ID = '33333333-3333-4333-8333-333333333333';
const VAR_B_ID = '44444444-4444-4444-8444-444444444444';
const ORDER_ID = '55555555-5555-4555-8555-555555555555';

const BASE_SHIPPING = {
  firstName: 'Eleanor',
  lastName: 'Vance',
  street: '14 Via Monte Napoleone',
  city: 'Milan',
  postalCode: '20121',
  country: 'Italy',
};

const PRODUCT_CATALOG = {
  [PROD_A_ID]: {
    id: PROD_A_ID,
    sku: 'AA-BLZ-001',
    slug: 'italian-leather-blazer',
    name: 'Italian Leather Blazer',
    price: 500,
    salePrice: null,
    isPublished: true,
    isInStock: true,
    stockQuantity: 10,
    prices: [{ regionCode: 'GLOBAL', currency: 'EUR', price: 500, salePrice: null, isActive: true }],
    images: [{ url: 'https://cdn.auraadorn.com/blazer.jpg' }],
    variants: [
      { id: VAR_A_ID, productId: PROD_A_ID, sku: 'AA-BLZ-001-BLK-M', size: 'M', color: 'Black', colorHex: '#111111', inStock: true, stockQuantity: 10 },
    ],
  },
  [PROD_B_ID]: {
    id: PROD_B_ID,
    sku: 'AA-COT-002',
    slug: 'milano-trench-coat',
    name: 'Milano Trench Coat',
    price: 750,
    salePrice: null,
    isPublished: true,
    isInStock: true,
    stockQuantity: 10,
    prices: [{ regionCode: 'GLOBAL', currency: 'EUR', price: 750, salePrice: null, isActive: true }],
    images: [{ url: 'https://cdn.auraadorn.com/coat.jpg' }],
    variants: [
      { id: VAR_B_ID, productId: PROD_B_ID, sku: 'AA-COT-002-BRN-L', size: 'L', color: 'Espresso', colorHex: '#3B2314', inStock: true, stockQuantity: 10 },
    ],
  },
};

function makeCheckoutBody(items) {
  return {
    customerEmail: 'eleanor@example.com',
    customerName: 'Eleanor Vance',
    market: 'GLOBAL',
    shippingAddress: BASE_SHIPPING,
    items,
  };
}

describe('OrderItem Optional Customization Note Suite', () => {
  let capturedOrderCreateData = null;
  let capturedResendPayloads = [];
  let persistedOrdersByNumber = new Map();
  let persistedOrdersById = new Map();

  beforeEach(() => {
    vi.restoreAllMocks();
    capturedOrderCreateData = null;
    capturedResendPayloads = [];
    persistedOrdersByNumber = new Map();
    persistedOrdersById = new Map();
    EmailService.clearIdempotencyCache();

    EmailService.setResendClient({
      emails: {
        send: vi.fn(async (payload) => {
          capturedResendPayloads.push(payload);
          return { data: { id: `msg_custom_${capturedResendPayloads.length}` }, error: null };
        }),
      },
    });

    vi.spyOn(SettingsService, 'getSettings').mockResolvedValue({
      shipping: { freeShippingThreshold: 250, standardShippingCost: 15 },
    });

    vi.spyOn(prisma.product, 'findUnique').mockImplementation(async ({ where }) => {
      return PRODUCT_CATALOG[where.id] || null;
    });

    vi.spyOn(prisma.order, 'findUnique').mockImplementation(async ({ where }) => {
      if (where.orderNumber) return persistedOrdersByNumber.get(where.orderNumber) || null;
      if (where.id) return persistedOrdersById.get(where.id) || null;
      return null;
    });

    vi.spyOn(prisma.orderStatusHistory, 'update').mockResolvedValue({});
    vi.spyOn(prisma.orderStatusHistory, 'delete').mockResolvedValue({});

    vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
      const tx = {
        $queryRaw: vi.fn(async (strings, ...values) => {
          const sql = strings.join('?');
          if (sql.includes('FROM products')) {
            const p = PRODUCT_CATALOG[values[0]];
            return p ? [{ id: p.id, is_in_stock: p.isInStock, is_published: p.isPublished, name: p.name, stock_quantity: p.stockQuantity }] : [];
          }
          if (sql.includes('FROM product_variants')) {
            for (const p of Object.values(PRODUCT_CATALOG)) {
              const v = p.variants.find((x) => x.id === values[0]);
              if (v) return [{ id: v.id, product_id: v.productId, in_stock: v.inStock, sku: v.sku, size: v.size, color: v.color, stock_quantity: v.stockQuantity }];
            }
            return [];
          }
          if (sql.includes('FROM inventory_reservations')) {
            return [];
          }
          return [{ id: ORDER_ID }];
        }),
        order: {
          create: vi.fn(async ({ data }) => {
            capturedOrderCreateData = data;
            const created = {
              id: ORDER_ID,
              orderNumber: data.orderNumber,
              customerEmail: data.customerEmail,
              customerName: data.customerName,
              customerPhone: data.customerPhone,
              market: data.market,
              currency: data.currency,
              subtotal: data.subtotal,
              shippingAmount: data.shippingAmount,
              taxAmount: data.taxAmount,
              discountAmount: data.discountAmount,
              totalAmount: data.totalAmount,
              orderStatus: data.orderStatus,
              paymentStatus: data.paymentStatus,
              customerNotes: data.customerNotes,
              shippingAddress: data.shippingAddress,
              billingAddress: data.billingAddress,
              accessTokenHash: data.accessTokenHash,
              createdAt: new Date('2026-12-01T18:00:00Z'),
              items: (data.items?.create || []).map((it, idx) => ({
                id: `item-${idx + 1}`,
                orderId: ORDER_ID,
                ...it,
              })),
              payments: [],
              statusHistory: [],
              reservations: [],
            };
            persistedOrdersByNumber.set(created.orderNumber, created);
            persistedOrdersById.set(created.id, created);
            return created;
          }),
        },
        orderStatusHistory: {
          findFirst: vi.fn(async () => null),
          create: vi.fn(async ({ data }) => ({ id: 'hist-1', ...data })),
          update: vi.fn(async () => ({})),
          delete: vi.fn(async () => ({})),
        },
        inventoryReservation: {
          create: vi.fn(async ({ data }) => ({ id: 'res-1', ...data })),
        },
      };
      return callback(tx);
    });
  });

  afterEach(() => {
    EmailService.setResendClient(null);
  });

  it('1. creates order cleanly without customizationNote (backward compatible)', async () => {
    const res = await request(app)
      .post('/api/v1/orders/checkout')
      .send(makeCheckoutBody([{ productId: PROD_A_ID, variantId: VAR_A_ID, quantity: 1 }]));

    expect(res.status).toBe(201);
    expect(res.body.data.order.items).toHaveLength(1);
    expect(res.body.data.order.items[0].customizationNote).toBeNull();
    expect(capturedOrderCreateData.items.create[0].customizationNote).toBeNull();
  });

  it('2. creates order with a valid trimmed customizationNote and persists it on OrderItem', async () => {
    const res = await request(app)
      .post('/api/v1/orders/checkout')
      .send(
        makeCheckoutBody([
          {
            productId: PROD_A_ID,
            variantId: VAR_A_ID,
            quantity: 1,
            customizationNote: '   Please use a darker brown lining.   ',
          },
        ])
      );

    expect(res.status).toBe(201);
    expect(res.body.data.order.items[0].customizationNote).toBe('Please use a darker brown lining.');
    expect(capturedOrderCreateData.items.create[0].customizationNote).toBe('Please use a darker brown lining.');
  });

  it('3. normalizes empty and whitespace-only customizationNote values to null', async () => {
    const res = await request(app)
      .post('/api/v1/orders/checkout')
      .send(
        makeCheckoutBody([
          { productId: PROD_A_ID, variantId: VAR_A_ID, quantity: 1, customizationNote: '   \t\n  ' },
          { productId: PROD_B_ID, variantId: VAR_B_ID, quantity: 1, customizationNote: '' },
        ])
      );

    expect(res.status).toBe(201);
    expect(res.body.data.order.items).toHaveLength(2);
    expect(res.body.data.order.items[0].customizationNote).toBeNull();
    expect(res.body.data.order.items[1].customizationNote).toBeNull();
  });

  it('4. rejects customizationNote exceeding 1,000 characters with 422 validation error', async () => {
    const oversized = 'a'.repeat(1001);
    const res = await request(app)
      .post('/api/v1/orders/checkout')
      .send(
        makeCheckoutBody([
          { productId: PROD_A_ID, variantId: VAR_A_ID, quantity: 1, customizationNote: oversized },
        ])
      );

    expect(res.status).toBe(422);
    expect(res.body.success).toBe(false);
    expect(() => normalizeCustomizationNote(oversized)).toThrow(/1000/);

    // Exactly 1,000 characters must be accepted
    const exact1000 = createCheckoutOrderSchema.safeParse(
      makeCheckoutBody([
        { productId: PROD_A_ID, variantId: VAR_A_ID, quantity: 1, customizationNote: 'b'.repeat(1000) },
      ])
    );
    expect(exact1000.success).toBe(true);
  });

  it('5. rejects invalid customizationNote types (number, boolean, object, array)', async () => {
    for (const invalidVal of [12345, true, { text: 'lining' }, ['lining']]) {
      const res = await request(app)
        .post('/api/v1/orders/checkout')
        .send(
          makeCheckoutBody([
            { productId: PROD_A_ID, variantId: VAR_A_ID, quantity: 1, customizationNote: invalidVal },
          ])
        );
      expect(res.status).toBe(422);
      expect(res.body.success).toBe(false);
    }
  });

  it('6. persists separate customization notes across multiple different products in one order', async () => {
    const res = await request(app)
      .post('/api/v1/orders/checkout')
      .send(
        makeCheckoutBody([
          { productId: PROD_A_ID, variantId: VAR_A_ID, quantity: 1, customizationNote: 'Dark brown silk lining' },
          { productId: PROD_B_ID, variantId: VAR_B_ID, quantity: 2, customizationNote: 'Shorten sleeves by 2cm' },
        ])
      );

    expect(res.status).toBe(201);
    const items = res.body.data.order.items;
    expect(items).toHaveLength(2);
    expect(items[0].customizationNote).toBe('Dark brown silk lining');
    expect(items[1].customizationNote).toBe('Shorten sleeves by 2cm');
    expect(res.body.data.order.subtotal).toBe(2000); // 500 + 2*750
  });

  it('7. persists multiple quantities of the same product with a single customization note', async () => {
    const res = await request(app)
      .post('/api/v1/orders/checkout')
      .send(
        makeCheckoutBody([
          { productId: PROD_A_ID, variantId: VAR_A_ID, quantity: 3, customizationNote: 'Brushed brass buttons' },
        ])
      );

    expect(res.status).toBe(201);
    const items = res.body.data.order.items;
    expect(items).toHaveLength(1);
    expect(items[0].quantity).toBe(3);
    expect(items[0].totalPrice).toBe(1500);
    expect(items[0].customizationNote).toBe('Brushed brass buttons');
  });

  it('8. preserves separate OrderItem rows when duplicate product/variant lines have different customization notes, and merges identical notes', async () => {
    const res = await request(app)
      .post('/api/v1/orders/checkout')
      .send(
        makeCheckoutBody([
          { productId: PROD_A_ID, variantId: VAR_A_ID, quantity: 1, customizationNote: 'Monogram A.V.' },
          { productId: PROD_A_ID, variantId: VAR_A_ID, quantity: 2, customizationNote: '  Monogram A.V.  ' },
          { productId: PROD_A_ID, variantId: VAR_A_ID, quantity: 1, customizationNote: 'Darker brown lining' },
          { productId: PROD_A_ID, variantId: VAR_A_ID, quantity: 1 },
        ])
      );

    expect(res.status).toBe(201);
    const items = res.body.data.order.items;
    // Lines 1 & 2 merge (qty 3, 'Monogram A.V.'); line 3 stays separate (qty 1); line 4 stays separate (qty 1, null)
    expect(items).toHaveLength(3);
    expect(items.find((i) => i.customizationNote === 'Monogram A.V.')?.quantity).toBe(3);
    expect(items.find((i) => i.customizationNote === 'Darker brown lining')?.quantity).toBe(1);
    expect(items.find((i) => i.customizationNote === null)?.quantity).toBe(1);
    expect(res.body.data.order.subtotal).toBe(2500); // 5 * 500
  });

  it('9 & 10. returns customizationNote in public order status (with valid guest token) and admin order detail without exposing accessTokenHash', async () => {
    const checkoutRes = await request(app)
      .post('/api/v1/orders/checkout')
      .send(
        makeCheckoutBody([
          { productId: PROD_A_ID, variantId: VAR_A_ID, quantity: 2, customizationNote: 'Inside monogram E.V.' },
        ])
      );

    expect(checkoutRes.status).toBe(201);
    const { order, accessToken } = checkoutRes.body.data;

    // Public status with valid token succeeds and includes customizationNote
    const statusRes = await request(app)
      .get(`/api/v1/orders/${order.orderNumber}/status`)
      .set('x-order-token', accessToken);

    expect(statusRes.status).toBe(200);
    expect(statusRes.body.data.accessTokenHash).toBeUndefined();
    expect(statusRes.body.data.items[0].customizationNote).toBe('Inside monogram E.V.');

    // Unrelated / invalid token is rejected (404)
    const badTokenRes = await request(app)
      .get(`/api/v1/orders/${order.orderNumber}/status`)
      .set('x-order-token', crypto.randomBytes(32).toString('hex'));
    expect(badTokenRes.status).toBe(404);

    // Admin order detail includes customizationNote
    const adminOrder = await orderService.getAdminOrderById(ORDER_ID);
    expect(adminOrder.items[0].customizationNote).toBe('Inside monogram E.V.');
  });

  it('11. includes HTML-escaped customizationNote in emails only when present, and omits section when empty', async () => {
    // Case A: Order with one customized item (including HTML characters) and one plain item
    const resWithNote = await request(app)
      .post('/api/v1/orders/checkout')
      .send(
        makeCheckoutBody([
          {
            productId: PROD_A_ID,
            variantId: VAR_A_ID,
            quantity: 2,
            customizationNote: 'Use darker lining <script>alert(1)</script> & brass zip',
          },
          {
            productId: PROD_B_ID,
            variantId: VAR_B_ID,
            quantity: 1,
            customizationNote: null,
          },
        ])
      );

    expect(resWithNote.status).toBe(201);
    expect(capturedResendPayloads).toHaveLength(1);
    const emailA = capturedResendPayloads[0];
    expect(emailA.html).toContain('Customization request:');
    expect(emailA.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; brass zip');
    expect(emailA.html).not.toContain('<script>alert(1)</script>');
    expect(emailA.text).toContain('Customization request: Use darker lining <script>alert(1)</script> & brass zip');
    // Only 1 occurrence of 'Customization request:' because item B has null note
    expect(emailA.html.match(/Customization request:/g)).toHaveLength(1);
    expect(emailA.text.match(/Customization request:/g)).toHaveLength(1);

    // Case B: Order with NO customization notes omits customization section entirely
    EmailService.clearIdempotencyCache();
    capturedResendPayloads = [];
    const resWithoutNote = await request(app)
      .post('/api/v1/orders/checkout')
      .send(makeCheckoutBody([{ productId: PROD_A_ID, variantId: VAR_A_ID, quantity: 1 }]));

    expect(resWithoutNote.status).toBe(201);
    expect(capturedResendPayloads).toHaveLength(1);
    expect(capturedResendPayloads[0].html).not.toContain('Customization request:');
    expect(capturedResendPayloads[0].text).not.toContain('Customization request:');
  });
});
