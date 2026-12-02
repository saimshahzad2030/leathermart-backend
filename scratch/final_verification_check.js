import { prisma } from '../src/lib/prisma.js';
import { PricingService } from '../src/services/pricing.service.js';
import fs from 'fs';

async function check() {
  console.log('=== 1. COLORS INSPECTION ===');
  const colors = await prisma.productColor.findMany({
    include: {
      productColors: {
        include: {
          product: {
            select: { name: true, sku: true }
          }
        }
      }
    }
  });
  console.log(JSON.stringify(colors.map(c => ({
    id: c.id,
    name: c.name,
    slug: c.slug,
    hex: c.hex,
    assignedCount: c.productColors.length,
    assignedTo: c.productColors.map(a => a.product.sku)
  })), null, 2));

  console.log('\n=== 2. SLUG & SKU COLLISION CHECK ===');
  const mapping = JSON.parse(fs.readFileSync('data/woocommerce_import_mapping.json', 'utf8'));
  const existingProducts = await prisma.product.findMany({
    select: { id: true, slug: true, sku: true, name: true }
  });
  const existingVariants = await prisma.productVariant.findMany({
    select: { id: true, sku: true }
  });

  const existingProductSlugs = new Set(existingProducts.map(p => p.slug));
  const existingProductSkus = new Set(existingProducts.map(p => p.sku));
  const existingVariantSkus = new Set(existingVariants.map(v => v.sku));

  console.log(`Existing Products count: ${existingProducts.length}`);
  console.log(`Existing Variants count: ${existingVariants.length}`);

  const proposedSlugs = mapping.products.map(p => p.slug);
  const proposedProductSkus = mapping.products.map(p => p.sku);
  const proposedVariantSkus = mapping.products.flatMap(p => p.variations.map(v => v.sku));

  console.log(`Proposed Product Slugs: ${proposedSlugs.length} (Unique: ${new Set(proposedSlugs).size})`);
  console.log(`Proposed Product SKUs: ${proposedProductSkus.length} (Unique: ${new Set(proposedProductSkus).size})`);
  console.log(`Proposed Variant SKUs: ${proposedVariantSkus.length} (Unique: ${new Set(proposedVariantSkus).size})`);

  const slugCollisions = proposedSlugs.filter(s => existingProductSlugs.has(s));
  const productSkuCollisions = proposedProductSkus.filter(s => existingProductSkus.has(s));
  const variantSkuCollisions = proposedVariantSkus.filter(s => existingVariantSkus.has(s));

  console.log('Slug collisions with existing DB:', slugCollisions);
  console.log('Product SKU collisions with existing DB:', productSkuCollisions);
  console.log('Variant SKU collisions with existing DB:', variantSkuCollisions);

  console.log('\n=== 5. PRICING SERVICE RESOLUTION TEST ===');
  // Mock product as would be created by import
  const mockProduct = {
    price: 950.00,
    salePrice: null,
    prices: [
      { regionCode: 'GLOBAL', currency: 'EUR', price: 950.00, salePrice: null, isActive: true },
      { regionCode: 'IT', currency: 'EUR', price: 950.00, salePrice: null, isActive: true },
    ]
  };

  const resGlobal = PricingService.resolvePrice(mockProduct, 'GLOBAL');
  const resIT = PricingService.resolvePrice(mockProduct, 'IT');
  const resPK = PricingService.resolvePrice(mockProduct, 'PK');

  console.log('GLOBAL resolution:', resGlobal);
  console.log('IT resolution:', resIT);
  console.log('PK resolution:', resPK);

  await prisma.$disconnect();
}

check().catch(e => {
  console.error(e);
  process.exit(1);
});
