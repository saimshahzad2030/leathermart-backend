import request from 'supertest';
import { app } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';

async function testApi() {
  console.log('=== STOREFRONT HTTP API VERIFICATION ===\n');

  // Test 1: Category - Top Grain Leather
  console.log('--- 1. GET /api/v1/products?category=top-grain-leather-mens ---');
  const resTG = await request(app)
    .get('/api/v1/products?category=top-grain-leather-mens')
    .expect(200);

  const tgProducts = resTG.body.data;
  console.log(`Status: 200 | Count: ${tgProducts.length}`);
  console.log(`First product: ${tgProducts[0]?.name} | Slug: ${tgProducts[0]?.slug} | Price: ${tgProducts[0]?.priceFormatted || tgProducts[0]?.price}`);
  if (tgProducts.length !== 7) {
    throw new Error(`Expected 7 Top Grain products, got ${tgProducts.length}`);
  }

  // Test 2: Category - Genuine Leather
  console.log('\n--- 2. GET /api/v1/products?category=genuine-leather-mens ---');
  const resGL = await request(app)
    .get('/api/v1/products?category=genuine-leather-mens')
    .expect(200);

  const glProducts = resGL.body.data;
  console.log(`Status: 200 | Count: ${glProducts.length}`);
  console.log(`First product: ${glProducts[0]?.name} | Slug: ${glProducts[0]?.slug} | Price: ${glProducts[0]?.priceFormatted || glProducts[0]?.price}`);
  if (glProducts.length !== 7) {
    throw new Error(`Expected 7 Genuine Leather products, got ${glProducts.length}`);
  }

  // Test 3: Product Detail - Top Grain Biker
  console.log('\n--- 3. GET /api/v1/products/mens-asymmetric-biker-leather-jacket-top-grain ---');
  const resDetail = await request(app)
    .get('/api/v1/products/mens-asymmetric-biker-leather-jacket-top-grain')
    .expect(200);

  const prod = resDetail.body.data;
  console.log(`Name: ${prod.name}`);
  console.log(`Price: €${prod.price} | Formatted: ${prod.formattedPrice || prod.priceFormatted}`);
  console.log(`Variants count: ${prod.variants?.length}`);
  console.log(`Images count: ${prod.images?.length}`);
  console.log(`Primary Image: ${prod.images?.[0]?.url}`);
  console.log(`Available Colors:`, JSON.stringify(prod.availableColors));
  console.log(`Available Sizes:`, JSON.stringify(prod.availableSizes));

  if (prod.variants?.length !== 18) {
    throw new Error(`Expected 18 variants, got ${prod.variants?.length}`);
  }
  if (prod.images?.length !== 15) {
    throw new Error(`Expected 15 images, got ${prod.images?.length}`);
  }

  // Test 4: Market Regional Resolution (IT)
  console.log('\n--- 4. GET /api/v1/products/mens-asymmetric-biker-leather-jacket-top-grain?market=IT ---');
  const resIT = await request(app)
    .get('/api/v1/products/mens-asymmetric-biker-leather-jacket-top-grain?market=IT')
    .expect(200);
  console.log(`Market IT Currency: ${resIT.body.data?.currency || 'EUR'} | Price: €${resIT.body.data?.price}`);

  // Test 5: Market Regional Resolution (PK -> Fallback to EUR)
  console.log('\n--- 5. GET /api/v1/products/mens-asymmetric-biker-leather-jacket-top-grain?market=PK ---');
  const resPK = await request(app)
    .get('/api/v1/products/mens-asymmetric-biker-leather-jacket-top-grain?market=PK')
    .expect(200);
  console.log(`Market PK Currency: ${resPK.body.data?.currency || 'EUR'} | Price: €${resPK.body.data?.price} (IsFallback: ${resPK.body.data?.isFallback ?? true})`);

  // Test 6: Verify Categories Endpoint
  console.log('\n--- 6. GET /api/v1/categories ---');
  const resCats = await request(app)
    .get('/api/v1/categories')
    .expect(200);
  const cats = resCats.body.data;
  const newCatSlugs = ['mens-leather-jackets', 'top-grain-leather-mens', 'genuine-leather-mens'];
  for (const s of newCatSlugs) {
    const found = cats.find(c => c.slug === s);
    console.log(`  Category [${s}]: ${found ? 'FOUND (' + found.name + ')' : 'NOT FOUND'}`);
    if (!found) throw new Error(`Category ${s} not found in /api/v1/categories`);
  }

  console.log('\n=== ALL STOREFRONT API CHECKS PASSED ===');
  await prisma.$disconnect();
}

testApi().catch(e => {
  console.error(e);
  process.exit(1);
});
