import fs from 'fs';

const data = JSON.parse(fs.readFileSync('data/woocommerce_import_mapping.json', 'utf8'));

console.log('Target Database:', data.targetDatabase);
console.log('Categories:', data.categories);
console.log('Sizes:', data.sizes);
console.log('Colors:', data.colors);
console.log('Pricing Architecture:', data.pricingArchitecture);
console.log(`Total Products: ${data.products.length}`);
console.log(`Total Variations: ${data.totalVariations}`);

data.products.forEach((p, i) => {
  console.log(`\nProduct ${i + 1}: [WC #${p.wcId}] ${p.name}`);
  console.log(`  SKU: ${p.sku} | Slug: ${p.slug}`);
  console.log(`  Assigned EUR Price: €${p.assignedPriceEur} | Category: ${p.categoryLabel} (${p.categorySlug})`);
  console.log(`  Leather: ${p.leatherType} | Images: ${p.imagesCount} | Variations: ${p.variations.length}`);
  console.log(`  Available Sizes (${p.availableSizes.length}): ${p.availableSizes.join(', ')}`);
  console.log(`  Available Colors (${p.availableColors.length}): ${p.availableColors.map(c => c.name).join(', ')}`);
  console.log(`  Variants Sample (first 3):`);
  p.variations.slice(0, 3).forEach(v => {
    console.log(`    - SKU: ${v.sku} | Size: ${v.size} | Color: ${v.color} | PriceOverride: ${v.priceOverride} | Effective: €${v.effectivePriceEur}`);
  });
  console.log(`  Variants Sample (2XL Black check):`);
  const twoXlBlack = p.variations.find(v => v.size === '2XL' && v.color === 'Black');
  if (twoXlBlack) {
    console.log(`    - Found 2XL Black: SKU: ${twoXlBlack.sku} | WC ID: ${twoXlBlack.wcId} | Size: ${twoXlBlack.size} | Color: ${twoXlBlack.color}`);
  } else {
    console.log(`    - MISSING 2XL Black!`);
  }
});
