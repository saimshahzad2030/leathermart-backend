import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'crypto';
import path from 'path';
import { URL } from 'url';
import dotenv from 'dotenv';
import { assertApprovedLocalTestDatabase } from './guards/test-database-guard.js';

const AUTHORIZED_STAGING_PROJECT_REF = 'vkgxxzwridblughncypm';
const FORBIDDEN_PRODUCTION_PROJECT_REF = 'ugrqloauuyexgjtctvom';
const AUTHORIZED_STAGING_SESSION_POOLER_HOST = 'aws-0-ap-northeast-2.pooler.supabase.com';
const FORBIDDEN_STAGING_DIRECT_IPV6_HOST = `db.${AUTHORIZED_STAGING_PROJECT_REF}.supabase.co`;
const AUTHORIZED_STAGING_USERNAME = `postgres.${AUTHORIZED_STAGING_PROJECT_REF}`;
const EXPECTED_STAGING_DB_NAME = 'postgres';
const EXPECTED_STAGING_PORT = '5432';

/**
 * Hardened Preflight Database Target Guard:
 * Executes BEFORE any `@prisma/client` or `src/services/inventory.service.js` module is imported,
 * ensuring neither independent Prisma clients nor the singleton `src/lib/prisma.js` can ever
 * be initialized against an unauthorized database.
 *
 * - Default mode (ALLOW_STAGING_VERIFICATION absent): strictly localhost / 127.0.0.1 + `leathermart_test`.
 * - Explicit staging Session Pooler mode (ALLOW_STAGING_VERIFICATION=vkgxxzwridblughncypm):
 *   strictly `postgres.vkgxxzwridblughncypm@aws-0-ap-northeast-2.pooler.supabase.com:5432/postgres` only.
 *   Production (`ugrqloauuyexgjtctvom`), transaction pooler port `6543`, direct IPv6-only host
 *   (`db.vkgxxzwridblughncypm.supabase.co`), other Supabase projects, other usernames/hosts/ports,
 *   and localhost are unconditionally rejected.
 */
export function assertApprovedDatabaseTarget(
  databaseUrl = process.env.DATABASE_URL,
  directUrl = process.env.DIRECT_URL,
  stagingOptIn = process.env.ALLOW_STAGING_VERIFICATION
) {
  if (!databaseUrl || !directUrl) {
    throw new Error(
      'TEST_GUARD_FATAL: Both DATABASE_URL and DIRECT_URL must be explicitly configured.'
    );
  }

  // Unconditional production block in all modes
  if (
    String(databaseUrl).toLowerCase().includes(FORBIDDEN_PRODUCTION_PROJECT_REF) ||
    String(directUrl).toLowerCase().includes(FORBIDDEN_PRODUCTION_PROJECT_REF) ||
    String(stagingOptIn || '').toLowerCase().includes(FORBIDDEN_PRODUCTION_PROJECT_REF)
  ) {
    throw new Error(
      `TEST_GUARD_FATAL: Production project '${FORBIDDEN_PRODUCTION_PROJECT_REF}' is strictly forbidden.`
    );
  }

  // Mode 1: Default localhost-only mode (when ALLOW_STAGING_VERIFICATION is absent)
  if (!stagingOptIn) {
    assertApprovedLocalTestDatabase(databaseUrl, directUrl);
    for (const [name, raw] of [
      ['DATABASE_URL', databaseUrl],
      ['DIRECT_URL', directUrl],
    ]) {
      const host = new URL(raw).hostname.toLowerCase();
      if (host !== 'localhost' && host !== '127.0.0.1') {
        throw new Error(
          `TEST_GUARD_FATAL: ${name} host '${host}' must be strictly 'localhost' or '127.0.0.1'.`
        );
      }
    }
    return { mode: 'local', host: new URL(databaseUrl).hostname.toLowerCase(), db: 'leathermart_test' };
  }

  // Mode 2: Explicit staging Session Pooler opt-in mode
  if (stagingOptIn !== AUTHORIZED_STAGING_PROJECT_REF) {
    throw new Error(
      `TEST_GUARD_FATAL: ALLOW_STAGING_VERIFICATION must equal '${AUTHORIZED_STAGING_PROJECT_REF}'.`
    );
  }

  const parsedDb = new URL(databaseUrl);
  const parsedDirect = new URL(directUrl);

  for (const [name, parsed] of [
    ['DATABASE_URL', parsedDb],
    ['DIRECT_URL', parsedDirect],
  ]) {
    const host = parsed.hostname.toLowerCase();
    const port = parsed.port || '5432';
    const dbName = parsed.pathname.replace(/^\//, '');
    const username = decodeURIComponent(parsed.username || '');

    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
      throw new Error(
        `TEST_GUARD_FATAL: ${name} host '${host}' is not allowed in staging verification mode.`
      );
    }

    if (host === FORBIDDEN_STAGING_DIRECT_IPV6_HOST) {
      throw new Error(
        `TEST_GUARD_FATAL: ${name} direct IPv6-only host '${host}' is rejected in staging Session Pooler mode.`
      );
    }

    if (port === '6543') {
      throw new Error(
        `TEST_GUARD_FATAL: ${name} transaction pooler port 6543 is forbidden; Session Pooler port 5432 is required.`
      );
    }

    if (port !== EXPECTED_STAGING_PORT) {
      throw new Error(
        `TEST_GUARD_FATAL: ${name} port '${port}' is not allowed; Session Pooler port '${EXPECTED_STAGING_PORT}' is required.`
      );
    }

    if (host !== AUTHORIZED_STAGING_SESSION_POOLER_HOST) {
      throw new Error(
        `TEST_GUARD_FATAL: ${name} host '${host}' does not match authorized staging Session Pooler host '${AUTHORIZED_STAGING_SESSION_POOLER_HOST}'.`
      );
    }

    if (username !== AUTHORIZED_STAGING_USERNAME) {
      throw new Error(
        `TEST_GUARD_FATAL: ${name} username does not match authorized staging Session Pooler username '${AUTHORIZED_STAGING_USERNAME}'.`
      );
    }

    if (dbName !== EXPECTED_STAGING_DB_NAME) {
      throw new Error(
        `TEST_GUARD_FATAL: ${name} database '${dbName}' does not match expected staging database '${EXPECTED_STAGING_DB_NAME}'.`
      );
    }
  }

  if (
    parsedDb.hostname.toLowerCase() !== parsedDirect.hostname.toLowerCase() ||
    (parsedDb.port || '5432') !== (parsedDirect.port || '5432') ||
    parsedDb.pathname.replace(/^\//, '') !== parsedDirect.pathname.replace(/^\//, '') ||
    decodeURIComponent(parsedDb.username || '') !== decodeURIComponent(parsedDirect.username || '')
  ) {
    throw new Error('TEST_GUARD_FATAL: DATABASE_URL and DIRECT_URL must identify the exact same staging Session Pooler target.');
  }

  return {
    mode: 'staging-session-pooler',
    projectRef: AUTHORIZED_STAGING_PROJECT_REF,
    host: AUTHORIZED_STAGING_SESSION_POOLER_HOST,
    port: EXPECTED_STAGING_PORT,
    username: AUTHORIZED_STAGING_USERNAME,
    db: EXPECTED_STAGING_DB_NAME,
  };
}

/**
 * Real PostgreSQL Concurrency, Lock-Order, Constraint & Restock Suite.
 *
 * Strictly requires an isolated local PostgreSQL database named `leathermart_test`
 * on localhost:5432. Uses two independent PrismaClient connections (`clientA`, `clientB`)
 * plus the guarded singleton Prisma instance used by `inventoryService.restockOrder`.
 */
describe('Real PostgreSQL Numeric Inventory Concurrency & Constraint Suite (localhost:5432/leathermart_test)', () => {
  let clientA;
  let clientB;
  let singletonPrisma;
  let inventoryService;

  const runTag = `invtest_${Date.now()}`;
  const createdCategorySlug = `cat-${runTag}`;
  let prod1Id;
  let prod2Id;
  let prodNoVarId;
  let var1Id;
  let var2Id;
  let consumedOrderId;
  const createdOrderIds = [];

  const createTestOrder = async (client, suffix, orderStatus = 'PENDING', paymentStatus = 'PENDING') => {
    const ord = await client.order.create({
      data: {
        orderNumber: `AA-PG-${runTag}-${suffix}`,
        customerEmail: `pgtest-${suffix}@example.com`,
        customerName: 'PG Concurrency Tester',
        market: 'GLOBAL',
        currency: 'EUR',
        subtotal: 500,
        shippingAmount: 0,
        taxAmount: 0,
        discountAmount: 0,
        totalAmount: 500,
        orderStatus,
        paymentStatus,
        shippingAddress: {
          firstName: 'PG',
          lastName: 'Test',
          street: '1 Main',
          city: 'Milan',
          postalCode: '20121',
          country: 'IT',
        },
        accessTokenHash: crypto.randomBytes(32).toString('hex'),
      },
    });
    createdOrderIds.push(ord.id);
    return ord;
  };

  beforeAll(async () => {
    // Load backend .env explicitly (does not overwrite already-set process.env vars)
    dotenv.config({ path: path.resolve(process.cwd(), '.env') });

    // Execute strict guard BEFORE dynamically importing PrismaClient or inventoryService
    assertApprovedDatabaseTarget();

    const [{ PrismaClient }, prismaMod, inventoryMod] = await Promise.all([
      import('@prisma/client'),
      import('../src/lib/prisma.js'),
      import('../src/services/inventory.service.js'),
    ]);

    singletonPrisma = prismaMod.prisma;
    inventoryService = inventoryMod.inventoryService;

    // Two independent PrismaClient connections for genuine PostgreSQL concurrency testing
    clientA = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
    clientB = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });

    await Promise.all([clientA.$connect(), clientB.$connect(), singletonPrisma.$connect()]);

    // Seed isolated test category, 2 variant products (stockQuantity = 5), and 1 non-variant product
    await clientA.category.create({
      data: { slug: createdCategorySlug, name: `Test Category ${runTag}`, description: 'Isolated test' },
    });

    const p1 = await clientA.product.create({
      data: {
        sku: `SKU-P1-${runTag}`,
        slug: `slug-p1-${runTag}`,
        name: `Test Jacket 1 ${runTag}`,
        categorySlug: createdCategorySlug,
        leatherType: 'Lambskin',
        description: 'Test',
        price: 500,
        isPublished: true,
        isInStock: true,
        stockQuantity: null,
        variants: {
          create: {
            sku: `SKU-V1-${runTag}`,
            size: 'M',
            color: 'Black',
            colorHex: '#000000',
            inStock: true,
            stockQuantity: 5,
          },
        },
      },
      include: { variants: true },
    });
    prod1Id = p1.id;
    var1Id = p1.variants[0].id;

    const p2 = await clientA.product.create({
      data: {
        sku: `SKU-P2-${runTag}`,
        slug: `slug-p2-${runTag}`,
        name: `Test Coat 2 ${runTag}`,
        categorySlug: createdCategorySlug,
        leatherType: 'Calfskin',
        description: 'Test',
        price: 700,
        isPublished: true,
        isInStock: true,
        stockQuantity: null,
        variants: {
          create: {
            sku: `SKU-V2-${runTag}`,
            size: 'L',
            color: 'Brown',
            colorHex: '#654321',
            inStock: true,
            stockQuantity: 5,
          },
        },
      },
      include: { variants: true },
    });
    prod2Id = p2.id;
    var2Id = p2.variants[0].id;

    const pNoVar = await clientA.product.create({
      data: {
        sku: `SKU-NV-${runTag}`,
        slug: `slug-nv-${runTag}`,
        name: `Test Accessory ${runTag}`,
        categorySlug: createdCategorySlug,
        leatherType: 'Calfskin',
        description: 'Test non-variant product',
        price: 150,
        isPublished: true,
        isInStock: true,
        stockQuantity: null,
      },
    });
    prodNoVarId = pNoVar.id;
  }, 60000);

  afterAll(async () => {
    if (!clientA) return;
    try {
      const catProducts = await clientA.product.findMany({
        where: { categorySlug: createdCategorySlug },
        select: { id: true },
      });
      const testProductIds = Array.from(
        new Set([prod1Id, prod2Id, prodNoVarId, ...catProducts.map((p) => p.id)].filter(Boolean))
      );
      // Strictly scoped deletion: ONLY records created by this test run, in FK-safe child-to-parent order
      if (testProductIds.length > 0) {
        await clientA.inventoryMovement.deleteMany({ where: { productId: { in: testProductIds } } });
      }
      if (createdOrderIds.length > 0) {
        await clientA.inventoryReservation.deleteMany({ where: { orderId: { in: createdOrderIds } } });
        await clientA.orderItem.deleteMany({ where: { orderId: { in: createdOrderIds } } });
        await clientA.order.deleteMany({ where: { id: { in: createdOrderIds } } });
      }
      if (testProductIds.length > 0) {
        await clientA.productVariant.deleteMany({ where: { productId: { in: testProductIds } } });
        await clientA.product.deleteMany({ where: { id: { in: testProductIds } } });
      }
      await clientA.category.deleteMany({ where: { slug: createdCategorySlug } });
    } finally {
      await Promise.allSettled([
        clientA?.$disconnect(),
        clientB?.$disconnect(),
        singletonPrisma?.$disconnect(),
      ]);
    }
  }, 60000);

  it('1. enforces PostgreSQL non-negative CHECK constraints on products and product_variants while allowing NULL and 0', async () => {
    // Negative values must fail at PostgreSQL constraint layer
    await expect(
      clientA.$executeRaw`UPDATE products SET stock_quantity = -1 WHERE id = ${prodNoVarId}::uuid`
    ).rejects.toThrow();

    await expect(
      clientA.$executeRaw`UPDATE product_variants SET stock_quantity = -1 WHERE id = ${var1Id}::uuid`
    ).rejects.toThrow();

    // 0 and NULL must remain valid on both tables
    await clientA.$executeRaw`UPDATE products SET stock_quantity = 0 WHERE id = ${prodNoVarId}::uuid`;
    await clientA.$executeRaw`UPDATE products SET stock_quantity = NULL WHERE id = ${prodNoVarId}::uuid`;
    await clientA.$executeRaw`UPDATE product_variants SET stock_quantity = 0 WHERE id = ${var1Id}::uuid`;
    await clientA.$executeRaw`UPDATE product_variants SET stock_quantity = NULL WHERE id = ${var1Id}::uuid`;
    // Restore var1Id to 5 for subsequent concurrency tests
    await clientA.$executeRaw`UPDATE product_variants SET stock_quantity = 5, in_stock = true WHERE id = ${var1Id}::uuid`;

    const restored = await clientA.productVariant.findUnique({ where: { id: var1Id } });
    expect(restored.stockQuantity).toBe(5);
  });

  it('2. blocks omitted variantId on a variant product in PostgreSQL', async () => {
    const ord = await createTestOrder(clientA, 'omit-var');
    await expect(
      clientA.$transaction((tx) =>
        inventoryService.reserveItems(tx, [{ productId: prod1Id, quantity: 1 }], ord.id)
      )
    ).rejects.toMatchObject({ errorCode: 'ERR_VARIANT_REQUIRED', statusCode: 400 });
  });

  it('3. serializes two independent-connection concurrent reservations competing for 5 units (3 + 3)', async () => {
    const ordA = await createTestOrder(clientA, 'conc-a');
    const ordB = await createTestOrder(clientB, 'conc-b');

    const [rA, rB] = await Promise.allSettled([
      clientA.$transaction((tx) =>
        inventoryService.reserveItems(tx, [{ productId: prod1Id, variantId: var1Id, quantity: 3 }], ordA.id)
      ),
      clientB.$transaction((tx) =>
        inventoryService.reserveItems(tx, [{ productId: prod1Id, variantId: var1Id, quantity: 3 }], ordB.id)
      ),
    ]);

    const fulfilled = [rA, rB].filter((r) => r.status === 'fulfilled');
    const rejected = [rA, rB].filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toMatchObject({
      errorCode: 'ERR_INSUFFICIENT_STOCK',
      statusCode: 409,
    });

    // Verify persisted active reserved quantity equals exactly 3 and available stock >= 0
    const activeRows = await clientA.inventoryReservation.findMany({
      where: {
        orderId: { in: [ordA.id, ordB.id] },
        status: 'ACTIVE',
      },
    });
    const totalReserved = activeRows.reduce((sum, r) => sum + r.quantity, 0);
    expect(totalReserved).toBe(3);

    const variantAfter = await clientA.productVariant.findUnique({ where: { id: var1Id } });
    expect(variantAfter.stockQuantity - totalReserved).toBe(2);
    expect(variantAfter.stockQuantity - totalReserved).toBeGreaterThanOrEqual(0);

    // Release test hold so next test starts cleanly with 5 available
    await clientA.inventoryReservation.updateMany({
      where: { orderId: { in: [ordA.id, ordB.id] } },
      data: { status: 'RELEASED' },
    });
  });

  const TX_OPTS = { maxWait: 15000, timeout: 25000 };

  it('4. prevents deadlocks when two independent connections reserve (P1, P2) in opposite orders', async () => {
    const ordA = await createTestOrder(clientA, 'dl-a');
    const ordB = await createTestOrder(clientB, 'dl-b');

    const [rA, rB] = await Promise.all([
      clientA.$transaction(
        (tx) =>
          inventoryService.reserveItems(
            tx,
            [
              { productId: prod1Id, variantId: var1Id, quantity: 1 },
              { productId: prod2Id, variantId: var2Id, quantity: 1 },
            ],
            ordA.id
          ),
        TX_OPTS
      ),
      clientB.$transaction(
        (tx) =>
          inventoryService.reserveItems(
            tx,
            [
              { productId: prod2Id, variantId: var2Id, quantity: 1 },
              { productId: prod1Id, variantId: var1Id, quantity: 1 },
            ],
            ordB.id
          ),
        TX_OPTS
      ),
    ]);

    expect(rA).toHaveLength(2);
    expect(rB).toHaveLength(2);

    await clientA.inventoryReservation.updateMany({
      where: { orderId: { in: [ordA.id, ordB.id] } },
      data: { status: 'RELEASED' },
    });
  });

  it('5. serializes two independent-connection concurrent payment consumptions without double-decrementing stock', async () => {
    const ord = await createTestOrder(clientA, 'double-consume');
    await clientA.$transaction(
      (tx) =>
        inventoryService.reserveItems(tx, [{ productId: prod1Id, variantId: var1Id, quantity: 2 }], ord.id),
      TX_OPTS
    );

    await Promise.all([
      clientA.$transaction((tx) => inventoryService.consumeReservations(tx, ord.id), TX_OPTS),
      clientB.$transaction((tx) => inventoryService.consumeReservations(tx, ord.id), TX_OPTS),
    ]);

    const afterVar = await clientA.productVariant.findUnique({ where: { id: var1Id } });
    expect(afterVar.stockQuantity).toBe(3); // 5 - 2 = 3 (never 1)

    const movements = await clientA.inventoryMovement.findMany({
      where: { orderId: ord.id, type: 'SALE_CONSUMED' },
    });
    expect(movements).toHaveLength(1);
    expect(movements[0].quantityDelta).toBe(-2);
  });

  it('6. overlaps concurrent reservation (clientA) and payment consumption (clientB) without deadlock (40P01) or negative stock', async () => {
    // Current var1 stock is 3. Create ordConsume holding 2 units (leaving 1 available).
    const ordConsume = await createTestOrder(clientB, 'overlap-consume', 'PENDING', 'PENDING');
    consumedOrderId = ordConsume.id;
    await clientB.$transaction(
      (tx) =>
        inventoryService.reserveItems(tx, [{ productId: prod1Id, variantId: var1Id, quantity: 2 }], ordConsume.id),
      TX_OPTS
    );

    const ordNew = await createTestOrder(clientA, 'overlap-reserve', 'PENDING', 'PENDING');

    const [reserveRes, consumeRes] = await Promise.allSettled([
      clientA.$transaction(
        (tx) =>
          inventoryService.reserveItems(tx, [{ productId: prod1Id, variantId: var1Id, quantity: 1 }], ordNew.id),
        TX_OPTS
      ),
      clientB.$transaction((tx) => inventoryService.consumeReservations(tx, ordConsume.id), TX_OPTS),
    ]);

    // Neither operation may fail with PostgreSQL deadlock (40P01)
    for (const outcome of [reserveRes, consumeRes]) {
      if (outcome.status === 'rejected') {
        expect(String(outcome.reason?.code || '')).not.toBe('40P01');
        expect(String(outcome.reason?.message || '')).not.toContain('deadlock');
      }
    }

    // Consumption must succeed cleanly with exactly 1 SALE_CONSUMED movement
    expect(consumeRes.status).toBe('fulfilled');
    expect(consumeRes.value.success).toBe(true);

    const consumeMovements = await clientA.inventoryMovement.findMany({
      where: { orderId: ordConsume.id, type: 'SALE_CONSUMED' },
    });
    expect(consumeMovements).toHaveLength(1);

    // Physical stock must be 3 - 2 = 1 (never negative)
    const variantAfter = await clientA.productVariant.findUnique({ where: { id: var1Id } });
    expect(variantAfter.stockQuantity).toBe(1);
    expect(variantAfter.stockQuantity).toBeGreaterThanOrEqual(0);

    // Reserve for 1 unit against remaining 1 unit must also succeed cleanly (or return explicit business conflict)
    if (reserveRes.status === 'fulfilled') {
      expect(reserveRes.value[0].quantity).toBe(1);
      await clientA.inventoryReservation.updateMany({
        where: { orderId: ordNew.id },
        data: { status: 'RELEASED' },
      });
    } else {
      expect(reserveRes.reason).toMatchObject({ errorCode: 'ERR_INSUFFICIENT_STOCK', statusCode: 409 });
    }
  });

  it('7. serializes concurrent restocking via inventoryService.restockOrder so stock increases once with exactly one movement', async () => {
    // Transition ordConsume (which consumed 2 units of var1; current stock = 1) to CANCELLED + PAID
    await clientA.order.update({
      where: { id: consumedOrderId },
      data: { orderStatus: 'CANCELLED', paymentStatus: 'PAID' },
    });

    const [r1, r2] = await Promise.allSettled([
      inventoryService.restockOrder(consumedOrderId, 'super@auraadorn.com', 'Concurrent restock A'),
      inventoryService.restockOrder(consumedOrderId, 'super@auraadorn.com', 'Concurrent restock B'),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toMatchObject({
      errorCode: 'ERR_ORDER_ALREADY_RESTOCKED',
      statusCode: 409,
    });

    // Physical stock increased exactly once: 1 + 2 = 3
    const variantAfter = await clientA.productVariant.findUnique({ where: { id: var1Id } });
    expect(variantAfter.stockQuantity).toBe(3);

    const restockMovements = await clientA.inventoryMovement.findMany({
      where: { orderId: consumedOrderId, type: 'ORDER_REFUND_RESTOCK' },
    });
    expect(restockMovements).toHaveLength(1);
    expect(restockMovements[0].quantityDelta).toBe(2);
  });

  it('8. excludes expired ACTIVE reservations immediately and verifies scoped cleanup without touching pre-existing rows', async () => {
    // Current var1 stock is 3. Insert an expired ACTIVE hold of 3 units for a test order.
    const ordExpired = await createTestOrder(clientA, 'exp-1');
    await clientA.inventoryReservation.create({
      data: {
        orderId: ordExpired.id,
        productId: prod1Id,
        variantId: var1Id,
        quantity: 3,
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() - 60 * 1000),
      },
    });

    // All 3 units must be immediately reservable even before cleanup runs
    const ordFresh = await createTestOrder(clientB, 'exp-2');
    const res = await clientB.$transaction(
      (tx) =>
        inventoryService.reserveItems(tx, [{ productId: prod1Id, variantId: var1Id, quantity: 3 }], ordFresh.id),
      TX_OPTS
    );
    expect(res[0].quantity).toBe(3);

    // Test-only scoped wrapper so cleanupExpiredReservations ONLY touches this test's expired order
    const scopedClient = {
      inventoryReservation: {
        updateMany: ({ where, data }) =>
          clientA.inventoryReservation.updateMany({
            where: {
              ...where,
              orderId: { in: [ordExpired.id] },
            },
            data,
          }),
      },
    };

    const swept = await inventoryService.cleanupExpiredReservations(scopedClient);
    expect(swept).toBe(1);

    const expiredAfter = await clientA.inventoryReservation.findFirst({
      where: { orderId: ordExpired.id },
    });
    expect(expiredAfter.status).toBe('RELEASED');

    // Fresh unexpired reservation must remain ACTIVE
    const freshAfter = await clientA.inventoryReservation.findFirst({
      where: { orderId: ordFresh.id },
    });
    expect(freshAfter.status).toBe('ACTIVE');
  });
});
