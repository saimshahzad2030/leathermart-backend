import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { prisma } from '../src/lib/prisma.js';
import { orderService } from '../src/services/order.service.js';
import { inventoryService } from '../src/services/inventory.service.js';
import { SettingsService } from '../src/services/settings.service.js';
import { EmailService } from '../src/services/email.service.js';
import { createCheckoutOrderSchema } from '../src/validators/order.validator.js';

describe('Ready-to-Wear Multi-Quantity Checkout & Inventory Concurrency Suite', () => {
  const prodA = '11111111-1111-4111-8111-111111111111';
  const varA = 'aaaaaaaa-1111-4111-8111-111111111111';
  const prodB = '22222222-2222-4222-8222-222222222222';
  const varB = 'bbbbbbbb-2222-4222-8222-222222222222';
  const prodC = '33333333-3333-4333-8333-333333333333';
  const varC = 'cccccccc-3333-4333-8333-333333333333';
  const orderId1 = '99999999-1111-4111-8111-111111111111';
  const orderId2 = '99999999-2222-4222-8222-222222222222';

  const catalog = {
    [prodA]: {
      id: prodA,
      name: 'Leather Jacket A',
      slug: 'leather-jacket-a',
      sku: 'AA-JKT-A',
      isPublished: true,
      isInStock: true,
      price: 500,
      salePrice: null,
      prices: [{ market: 'GLOBAL', price: 500, salePrice: null }],
      images: [{ url: 'https://cdn.example.com/a.jpg' }],
      variants: [{ id: varA, productId: prodA, sku: 'AA-JKT-A-M', size: 'M', color: 'Black', colorHex: '#000', inStock: true }],
    },
    [prodB]: {
      id: prodB,
      name: 'Leather Coat B',
      slug: 'leather-coat-b',
      sku: 'AA-CT-B',
      isPublished: true,
      isInStock: true,
      price: 700,
      salePrice: null,
      prices: [{ market: 'GLOBAL', price: 700, salePrice: null }],
      images: [{ url: 'https://cdn.example.com/b.jpg' }],
      variants: [{ id: varB, productId: prodB, sku: 'AA-CT-B-L', size: 'L', color: 'Cognac', colorHex: '#8B4513', inStock: true }],
    },
    [prodC]: {
      id: prodC,
      name: 'Leather Vest C',
      slug: 'leather-vest-c',
      sku: 'AA-VST-C',
      isPublished: true,
      isInStock: true,
      price: 300,
      salePrice: null,
      prices: [{ market: 'GLOBAL', price: 300, salePrice: null }],
      images: [{ url: 'https://cdn.example.com/c.jpg' }],
      variants: [{ id: varC, productId: prodC, sku: 'AA-VST-C-S', size: 'S', color: 'Espresso', colorHex: '#3B2F2F', inStock: true }],
    },
  };

  const basePayload = {
    customerEmail: 'buyer@example.com',
    customerName: 'Alex Mercer',
    market: 'GLOBAL',
    shippingAddress: {
      firstName: 'Alex',
      lastName: 'Mercer',
      street: '10 Via Roma',
      city: 'Milan',
      postalCode: '20121',
      country: 'Italy',
    },
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(SettingsService, 'getSettings').mockResolvedValue({
      shipping: { freeShippingThreshold: 250, standardShippingCost: 15 },
    });
    vi.spyOn(prisma.product, 'findUnique').mockImplementation(async ({ where }) => {
      return catalog[where.id] || null;
    });
  });

  afterEach(() => {
    EmailService.setResendClient(null);
  });

  it('1. accepts one product x 1 in Zod validation and checkout totals', async () => {
    const parsed = createCheckoutOrderSchema.parse({
      ...basePayload,
      items: [{ productId: prodA, variantId: varA, quantity: 1 }],
    });
    expect(parsed.items[0].quantity).toBe(1);

    const totals = await orderService.calculateCheckoutTotals(parsed.items, 'GLOBAL');
    expect(totals.subtotal).toBe(500);
    expect(totals.totalAmount).toBe(500);
    expect(totals.items[0].quantity).toBe(1);
    expect(totals.items[0].totalPrice).toBe(500);
  });

  it('2. accepts one product x 2 without any 1-piece restriction', async () => {
    const parsed = createCheckoutOrderSchema.parse({
      ...basePayload,
      items: [{ productId: prodA, variantId: varA, quantity: 2 }],
    });
    expect(parsed.items[0].quantity).toBe(2);

    const totals = await orderService.calculateCheckoutTotals(parsed.items, 'GLOBAL');
    expect(totals.subtotal).toBe(1000);
    expect(totals.totalAmount).toBe(1000);
    expect(totals.items[0].quantity).toBe(2);
    expect(totals.items[0].unitPrice).toBe(500);
    expect(totals.items[0].totalPrice).toBe(1000);
  });

  it('3. accepts one product x 5 when stock allows (stock 5, requested 5)', async () => {
    const parsed = createCheckoutOrderSchema.parse({
      ...basePayload,
      items: [{ productId: prodA, variantId: varA, quantity: 5 }],
    });
    const totals = await orderService.calculateCheckoutTotals(parsed.items, 'GLOBAL');
    expect(totals.subtotal).toBe(2500);
    expect(totals.items[0].quantity).toBe(5);

    const mockTx = {
      $queryRaw: vi.fn()
        .mockResolvedValueOnce([{ id: prodA, is_in_stock: true, is_published: true, name: 'Leather Jacket A' }])
        .mockResolvedValueOnce([{ id: varA, product_id: prodA, in_stock: true, stock_quantity: 5 }])
        .mockResolvedValueOnce([]),
      inventoryReservation: {
        create: vi.fn().mockImplementation(async ({ data }) => ({ id: 'res-5', ...data })),
      },
    };

    const reservations = await inventoryService.reserveItems(mockTx, totals.items, orderId1);
    expect(reservations).toHaveLength(1);
    expect(reservations[0].quantity).toBe(5);
  });

  it('4. accepts multiple different products in one order', async () => {
    const parsed = createCheckoutOrderSchema.parse({
      ...basePayload,
      items: [
        { productId: prodA, variantId: varA, quantity: 1 },
        { productId: prodB, variantId: varB, quantity: 1 },
      ],
    });
    const totals = await orderService.calculateCheckoutTotals(parsed.items, 'GLOBAL');
    expect(totals.items).toHaveLength(2);
    expect(totals.subtotal).toBe(1200);
  });

  it('5. accepts multiple products with different quantities (A x 1, B x 2, C x 3) and merges duplicate lines', async () => {
    const parsed = createCheckoutOrderSchema.parse({
      ...basePayload,
      items: [
        { productId: prodA, variantId: varA, quantity: 1 },
        { productId: prodB, variantId: varB, quantity: 2 },
        { productId: prodC, variantId: varC, quantity: 3 },
      ],
    });
    const totals = await orderService.calculateCheckoutTotals(parsed.items, 'GLOBAL');
    expect(totals.items).toHaveLength(3);
    expect(totals.subtotal).toBe(500 * 1 + 700 * 2 + 300 * 3); // 2800
    expect(totals.totalAmount).toBe(2800);

    // Duplicate lines for the same product/variant are merged cleanly
    const merged = await orderService.calculateCheckoutTotals(
      [
        { productId: prodC, variantId: varC, quantity: 1 },
        { productId: prodC, variantId: varC, quantity: 2 },
      ],
      'GLOBAL'
    );
    expect(merged.items).toHaveLength(1);
    expect(merged.items[0].quantity).toBe(3);
    expect(merged.subtotal).toBe(900);
  });

  it('6. rejects quantity exceeding available stock (stock 5, requested 6) and rejects quantity < 1', async () => {
    const invalidParse = createCheckoutOrderSchema.safeParse({
      ...basePayload,
      items: [{ productId: prodA, variantId: varA, quantity: 0 }],
    });
    expect(invalidParse.success).toBe(false);

    const mockTx = {
      $queryRaw: vi.fn()
        .mockResolvedValueOnce([{ id: prodA, is_in_stock: true, is_published: true, name: 'Leather Jacket A' }])
        .mockResolvedValueOnce([{ id: varA, product_id: prodA, in_stock: true, stock_quantity: 5 }])
        .mockResolvedValueOnce([]),
      inventoryReservation: { create: vi.fn() },
    };

    await expect(
      inventoryService.reserveItems(
        mockTx,
        [{ productId: prodA, variantId: varA, quantity: 6 }],
        orderId1
      )
    ).rejects.toMatchObject({
      errorCode: 'ERR_INSUFFICIENT_STOCK',
      statusCode: 409,
    });
    expect(mockTx.inventoryReservation.create).not.toHaveBeenCalled();
  });

  it('7. prevents concurrent checkout from overselling remaining inventory', async () => {
    // Shared simulated DB state: 5 units available; two concurrent checkouts each request 3 units.
    // Row-lock mutex mirrors PostgreSQL SELECT ... FOR UPDATE serialization.
    const activeReservations = [];
    let rowLock = Promise.resolve();

    const runSerializedReservation = async (orderId, qty) => {
      const prev = rowLock;
      let release;
      rowLock = new Promise((r) => {
        release = r;
      });
      await prev;
      try {
        const mockTx = {
          $queryRaw: vi.fn()
            .mockResolvedValueOnce([{ id: prodA, is_in_stock: true, is_published: true, name: 'Leather Jacket A' }])
            .mockResolvedValueOnce([{ id: varA, product_id: prodA, in_stock: true, stock_quantity: 5 }])
            .mockResolvedValueOnce(
              activeReservations.filter((r) => r.order_id !== orderId)
            ),
          inventoryReservation: {
            create: vi.fn().mockImplementation(async ({ data }) => {
              const row = {
                id: `res-${activeReservations.length + 1}`,
                order_id: data.orderId,
                quantity: data.quantity,
                status: data.status,
                expires_at: data.expiresAt,
              };
              activeReservations.push(row);
              return row;
            }),
          },
        };
        return await inventoryService.reserveItems(
          mockTx,
          [{ productId: prodA, variantId: varA, quantity: qty }],
          orderId
        );
      } finally {
        release();
      }
    };

    const [res1, res2] = await Promise.allSettled([
      runSerializedReservation(orderId1, 3),
      runSerializedReservation(orderId2, 3),
    ]);

    const fulfilled = [res1, res2].filter((r) => r.status === 'fulfilled');
    const rejected = [res1, res2].filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason.errorCode).toBe('ERR_INSUFFICIENT_STOCK');
    expect(rejected[0].reason.statusCode).toBe(409);

    const totalReserved = activeReservations.reduce((sum, r) => sum + r.quantity, 0);
    expect(totalReserved).toBe(3); // Never oversells beyond 5
  });

  it('8. sends multi-quantity order confirmation email with accurate line totals and grand total (Resend mocked)', async () => {
    const mockResend = {
      emails: {
        send: vi.fn().mockResolvedValue({ data: { id: 'msg_multi_qty_1' }, error: null }),
      },
    };
    EmailService.setResendClient(mockResend);
    EmailService.clearIdempotencyCache();

    vi.spyOn(prisma, '$transaction').mockImplementation(async (cb) => {
      const tx = {
        $queryRaw: vi.fn().mockResolvedValue([{ id: orderId1 }]),
        orderStatusHistory: {
          findFirst: vi.fn().mockResolvedValue(null),
          create: vi.fn().mockResolvedValue({ id: 'hist-1' }),
        },
      };
      return cb(tx);
    });
    vi.spyOn(prisma.orderStatusHistory, 'update').mockResolvedValue({});

    const multiOrder = {
      id: orderId1,
      orderNumber: 'AA-20261201-MULTI',
      customerEmail: 'buyer@example.com',
      customerName: 'Alex Mercer',
      orderStatus: 'PENDING',
      paymentStatus: 'PENDING',
      currency: 'EUR',
      subtotal: 2800,
      shippingAmount: 0,
      discountAmount: 0,
      taxAmount: 0,
      totalAmount: 2800,
      createdAt: '2026-12-01T12:00:00.000Z',
      items: [
        { id: '1', productName: 'Leather Jacket A', size: 'M', color: 'Black', quantity: 1, unitPrice: 500, totalPrice: 500 },
        { id: '2', productName: 'Leather Coat B', size: 'L', color: 'Cognac', quantity: 2, unitPrice: 700, totalPrice: 1400 },
        { id: '3', productName: 'Leather Vest C', size: 'S', color: 'Espresso', quantity: 3, unitPrice: 300, totalPrice: 900 },
      ],
    };

    const emailRes = await EmailService.sendOrderStatusLink({
      order: multiOrder,
      rawAccessToken: 'tok_multi_qty_test',
      eventType: 'ORDER_CREATED',
    });

    expect(emailRes.sent).toBe(true);
    const [payload] = mockResend.emails.send.mock.calls[0];
    expect(payload.html).toContain('Leather Jacket A');
    expect(payload.html).toContain('Leather Coat B');
    expect(payload.html).toContain('Leather Vest C');
    expect(payload.html).toContain('€1,400.00');
    expect(payload.html).toContain('€900.00');
    expect(payload.html).toContain('€2,800.00');
  });
});
