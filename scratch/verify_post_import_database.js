import { prisma } from '../src/lib/prisma.js';
import fs from 'fs';

async function verify() {
  console.log('=== POST-IMPORT DATABASE VERIFICATION ===\n');

  // Baseline snapshot
  const preSnapshot = JSON.parse(fs.readFileSync('scratch/pre_import_snapshot.json', 'utf8'));

  // Post counts
  const postCounts = {
    products: await prisma.product.count(),
    variants: await prisma.productVariant.count(),
    categories: await prisma.category.count(),
    colors: await prisma.productColor.count(),
    sizes: await prisma.productSize.count(),
    images: await prisma.productImage.count(),
    prices: await prisma.productPrice.count(),
    colorAssignments: await prisma.productColorAssignment.count(),
    sizeAssignments: await prisma.productSizeAssignment.count(),
    users: await prisma.adminUser.count(),
    orders: await prisma.order.count(),
    orderItems: await prisma.orderItem.count(),
    orderStatusHistory: await prisma.orderStatusHistory.count(),
    payments: await prisma.payment.count(),
    paymentWebhookEvents: await prisma.paymentWebhookEvent.count(),
    inventoryReservations: await prisma.inventoryReservation.count(),
  };

  console.log('--- 1. BEFORE VS AFTER TABLE COUNTS ---');
  for (const key of Object.keys(postCounts)) {
    const diff = postCounts[key] - preSnapshot.counts[key];
    console.log(`  ${key}: before=${preSnapshot.counts[key]}, after=${postCounts[key]} (diff: +${diff})`);
  }

  // 2. Existing products preservation
  console.log('\n--- 2. VERIFY EXISTING 5 PRODUCTS INTACT ---');
  for (const exp of preSnapshot.existingProducts) {
    const p = await prisma.product.findUnique({
      where: { sku: exp.sku },
      include: { variants: true, prices: true, images: true }
    });
    if (!p) {
      throw new Error(`CRITICAL: Existing product ${exp.sku} missing!`);
    }
    console.log(`  [Preserved] ${p.sku} | ${p.name} | Variants: ${p.variants.length} | Prices: ${p.prices.map(pr => `${pr.regionCode}:${pr.currency}`).join(', ')}`);
  }

  // 3. Imported 14 products inspection
  console.log('\n--- 3. VERIFY 14 IMPORTED PRODUCTS & RELATIONS ---');
  const manifest = JSON.parse(fs.readFileSync('data/woocommerce_import_mapping.json', 'utf8'));
  const importedSlugs = manifest.products.map(p => p.slug);

  const importedProducts = await prisma.product.findMany({
    where: { slug: { in: importedSlugs } },
    include: {
      variants: true,
      images: { orderBy: { sortOrder: 'asc' } },
      prices: true,
      sizeAssignments: { include: { size: true } },
      colorAssignments: { include: { color: true } },
    },
    orderBy: { sortOrder: 'asc' }
  });

  console.log(`Found ${importedProducts.length} imported products in database.`);

  const verificationDetails = [];
  let totalImportedVariants = 0;
  let totalImportedImages = 0;
  let totalPkrPricesFound = 0;

  for (const p of importedProducts) {
    const primaryImgs = p.images.filter(img => img.isPrimary);
    const hoverImgs = p.images.filter(img => img.isHover);
    const pkrPrices = p.prices.filter(pr => pr.currency === 'PKR' || pr.regionCode === 'PK');
    totalPkrPricesFound += pkrPrices.length;
    totalImportedVariants += p.variants.length;
    totalImportedImages += p.images.length;

    const sizes = p.sizeAssignments.map(sa => sa.size.name);
    const colors = p.colorAssignments.map(ca => ca.color.name);

    const detail = {
      sku: p.sku,
      slug: p.slug,
      name: p.name,
      priceEur: Number(p.price),
      variantCount: p.variants.length,
      imageCount: p.images.length,
      hasSinglePrimaryImage: primaryImgs.length === 1 && primaryImgs[0].sortOrder === 1,
      primaryImageUrl: primaryImgs[0]?.url,
      hasHoverImage: hoverImgs.length === 1 && hoverImgs[0].sortOrder === 2,
      prices: p.prices.map(pr => `${pr.regionCode}:${pr.currency} €${pr.price}`),
      sizesCount: sizes.length,
      sizes: sizes.join(', '),
      colorsCount: colors.length,
      colors: colors.join(', '),
      variantPriceOverridesNull: p.variants.every(v => v.priceOverride === null),
    };

    verificationDetails.push(detail);
    console.log(`  [Product] ${p.sku} | ${p.name}`);
    console.log(`    Price: €${p.price} | Variants: ${p.variants.length} | Images: ${p.images.length} (Primary: ${detail.hasSinglePrimaryImage}, Hover: ${detail.hasHoverImage})`);
    console.log(`    Sizes (${detail.sizesCount}): ${detail.sizes}`);
    console.log(`    Colors (${detail.colorsCount}): ${detail.colors}`);
    console.log(`    Regional Prices: ${detail.prices.join(' | ')}`);
  }

  console.log('\n--- 4. TOTALS & SAFETY VERIFICATION ---');
  console.log(`Total Imported Parent Products: ${importedProducts.length} (Expected: 14)`);
  console.log(`Total Imported Child Variants: ${totalImportedVariants} (Expected: 252)`);
  console.log(`Total Imported Images: ${totalImportedImages} (Expected: 207)`);
  console.log(`Total PKR Price Records Found on Imported Products: ${totalPkrPricesFound} (Expected: 0)`);

  fs.writeFileSync('scratch/post_import_verification.json', JSON.stringify({
    counts: { pre: preSnapshot.counts, post: postCounts },
    importedProductsSummary: verificationDetails,
    timestamp: new Date().toISOString()
  }, null, 2));

  await prisma.$disconnect();
}

verify().catch(e => {
  console.error(e);
  process.exit(1);
});
