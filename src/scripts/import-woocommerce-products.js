import { prisma } from '../lib/prisma.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

export function buildImportedProductImages(productId, productName, imageUrls = []) {
  return imageUrls.map((url, idx) => ({
    productId,
    url,
    alt: `${productName} - View ${idx + 1}`,
    isPrimary: idx === 0,
    isHover: idx === 1,
    type: idx === 0 ? 'perspective' : 'detail',
    sortOrder: idx + 1,
  }));
}

async function runImport() {
  console.log('--- STARTING WOOCOMMERCE PRODUCT IMPORT ---');

  // Safety check: verify database host / target
  const dbUrl = process.env.DATABASE_URL || '';
  if (!dbUrl.includes('vkgxxzwridblughncypm')) {
    throw new Error('ABORT: DATABASE_URL does not match authorized staging reference vkgxxzwridblughncypm!');
  }
  console.log('Safety check passed: Connected to verified staging project vkgxxzwridblughncypm.');

  // Load manifest
  const mappingPath = path.resolve('data/woocommerce_import_mapping.json');
  if (!fs.existsSync(mappingPath)) {
    throw new Error(`Mapping file not found at ${mappingPath}`);
  }
  const mapping = JSON.parse(fs.readFileSync(mappingPath, 'utf8'));
  console.log(`Loaded manifest: ${mapping.products.length} products, ${mapping.totalVariations} variants.`);

  // 1. Upsert Categories
  console.log('\n--- 1. Upserting Categories ---');
  for (const cat of mapping.categories) {
    const res = await prisma.category.upsert({
      where: { slug: cat.slug },
      update: {
        name: cat.name,
        isPublished: true,
      },
      create: {
        name: cat.name,
        slug: cat.slug,
        subtitle: cat.type === 'leaf' ? `${cat.name} Collection` : "Men's Luxury Leather Jackets",
        description: `Premium hand-selected ${cat.name.toLowerCase()} tailored for enduring elegance.`,
        isPublished: true,
      },
    });
    console.log(`  [Category] Upserted: ${res.name} (${res.slug}) -> ID: ${res.id}`);
  }

  // 2. Ensure Sizes
  console.log('\n--- 2. Ensuring Sizes ---');
  const sizeMap = {};
  // First, map existing reused sizes
  for (const s of mapping.sizes.reusedExisting) {
    const existing = await prisma.productSize.findUnique({ where: { slug: s.slug } });
    if (!existing) {
      throw new Error(`Expected existing size ${s.name} (${s.slug}) not found!`);
    }
    sizeMap[s.name] = existing.id;
    console.log(`  [Size Reused] ${s.name} -> ID: ${existing.id}`);
  }
  // Next, upsert missing sizes
  for (const s of mapping.sizes.newToCreate) {
    const res = await prisma.productSize.upsert({
      where: { slug: s.slug },
      update: { name: s.name, sortOrder: s.sortOrder, isActive: true },
      create: { name: s.name, slug: s.slug, sortOrder: s.sortOrder, isActive: true },
    });
    sizeMap[s.name] = res.id;
    console.log(`  [Size Created/Ensured] ${res.name} -> ID: ${res.id}`);
  }

  // 3. Ensure Colors
  console.log('\n--- 3. Ensuring Colors ---');
  const colorMap = {};
  // Black (reused)
  const blackRes = await prisma.productColor.upsert({
    where: { slug: 'black' },
    update: { hex: '#11100F', isActive: true },
    create: { name: 'Black', slug: 'black', hex: '#11100F', sortOrder: 1, isActive: true },
  });
  colorMap['Black'] = blackRes.id;
  console.log(`  [Color Reused] Black -> ID: ${blackRes.id} (Hex: ${blackRes.hex})`);

  // Brown (new)
  const brownRes = await prisma.productColor.upsert({
    where: { slug: 'brown' },
    update: { name: 'Brown', hex: '#4a2e1b', sortOrder: 6, isActive: true },
    create: { name: 'Brown', slug: 'brown', hex: '#4a2e1b', sortOrder: 6, isActive: true },
  });
  colorMap['Brown'] = brownRes.id;
  console.log(`  [Color Created/Ensured] Brown -> ID: ${brownRes.id} (Hex: ${brownRes.hex})`);

  // Tan (new)
  const tanRes = await prisma.productColor.upsert({
    where: { slug: 'tan' },
    update: { name: 'Tan', hex: '#d2b48c', sortOrder: 7, isActive: true },
    create: { name: 'Tan', slug: 'tan', hex: '#d2b48c', sortOrder: 7, isActive: true },
  });
  colorMap['Tan'] = tanRes.id;
  console.log(`  [Color Created/Ensured] Tan -> ID: ${tanRes.id} (Hex: ${tanRes.hex})`);

  // 4. Import Products & Relations
  console.log('\n--- 4. Importing 14 Parent Products & 252 Variants ---');
  const stats = {
    productsUpserted: 0,
    variantsUpserted: 0,
    imagesUpserted: 0,
    pricesUpserted: 0,
    sizeAssignmentsUpserted: 0,
    colorAssignmentsUpserted: 0,
  };

  const productResults = [];

  for (let i = 0; i < mapping.products.length; i++) {
    const p = mapping.products[i];
    console.log(`\nImporting Product ${i + 1}/${mapping.products.length}: [WC #${p.wcId}] ${p.name}`);

    // A. Upsert Product
    const product = await prisma.product.upsert({
      where: { slug: p.slug },
      update: {
        sku: p.sku,
        name: p.name,
        tagline: p.tagline || '',
        categorySlug: p.categorySlug,
        categoryLabel: p.categoryLabel,
        gender: 'men',
        styles: ['biker', 'luxury', 'classic'],
        leatherType: p.leatherType,
        hardware: 'Antiqued Silver-Tone & Brass Zippers',
        lining: 'Breathable Quilted Satin / Viscose Lining',
        modelInfo: 'Model is 185cm wearing size L',
        description: p.description || p.tagline || p.name,
        editorialQuote: 'Handcrafted precision cut from select hides, built to age with character.',
        price: p.assignedPriceEur,
        salePrice: null,
        isFeatured: false,
        isBestseller: true,
        isNewArrival: true,
        isPublished: true,
        isInStock: true,
        sortOrder: i + 10,
        specifications: [
          p.leatherType,
          'Heavy-duty YKK hardware and reinforced stitching',
          'Dual exterior hand-warmer pockets and secure interior pocket',
          'Engineered ergonomic fit for ease of movement',
        ],
        careInstructions: [
          'Professional leather specialist clean only',
          'Store on a broad hanger away from direct sunlight',
          'Condition periodically with neutral leather balm',
        ],
        availableColors: [
          { name: 'Black', hex: '#11100F' },
          { name: 'Brown', hex: '#4a2e1b' },
          { name: 'Tan', hex: '#d2b48c' },
        ],
        availableSizes: ['S', 'M', 'L', 'XL', '2XL', '3XL'],
      },
      create: {
        sku: p.sku,
        slug: p.slug,
        name: p.name,
        tagline: p.tagline || '',
        categorySlug: p.categorySlug,
        categoryLabel: p.categoryLabel,
        gender: 'men',
        styles: ['biker', 'luxury', 'classic'],
        leatherType: p.leatherType,
        hardware: 'Antiqued Silver-Tone & Brass Zippers',
        lining: 'Breathable Quilted Satin / Viscose Lining',
        modelInfo: 'Model is 185cm wearing size L',
        description: p.description || p.tagline || p.name,
        editorialQuote: 'Handcrafted precision cut from select hides, built to age with character.',
        price: p.assignedPriceEur,
        salePrice: null,
        isFeatured: false,
        isBestseller: true,
        isNewArrival: true,
        isPublished: true,
        isInStock: true,
        sortOrder: i + 10,
        specifications: [
          p.leatherType,
          'Heavy-duty YKK hardware and reinforced stitching',
          'Dual exterior hand-warmer pockets and secure interior pocket',
          'Engineered ergonomic fit for ease of movement',
        ],
        careInstructions: [
          'Professional leather specialist clean only',
          'Store on a broad hanger away from direct sunlight',
          'Condition periodically with neutral leather balm',
        ],
        availableColors: [
          { name: 'Black', hex: '#11100F' },
          { name: 'Brown', hex: '#4a2e1b' },
          { name: 'Tan', hex: '#d2b48c' },
        ],
        availableSizes: ['S', 'M', 'L', 'XL', '2XL', '3XL'],
      },
    });

    // B. Upsert Regional Prices (GLOBAL and IT only, NO PKR)
    await prisma.productPrice.upsert({
      where: {
        productId_regionCode: {
          productId: product.id,
          regionCode: 'GLOBAL',
        },
      },
      update: {
        currency: 'EUR',
        price: p.assignedPriceEur,
        salePrice: null,
        isActive: true,
      },
      create: {
        productId: product.id,
        regionCode: 'GLOBAL',
        currency: 'EUR',
        price: p.assignedPriceEur,
        salePrice: null,
        isActive: true,
      },
    });

    await prisma.productPrice.upsert({
      where: {
        productId_regionCode: {
          productId: product.id,
          regionCode: 'IT',
        },
      },
      update: {
        currency: 'EUR',
        price: p.assignedPriceEur,
        salePrice: null,
        isActive: true,
      },
      create: {
        productId: product.id,
        regionCode: 'IT',
        currency: 'EUR',
        price: p.assignedPriceEur,
        salePrice: null,
        isActive: true,
      },
    });

    // C. Upsert ProductVariants (18 variants)
    const upsertedVariants = [];
    for (const v of p.variations) {
      const vRes = await prisma.productVariant.upsert({
        where: { sku: v.sku },
        update: {
          productId: product.id,
          size: v.size,
          color: v.color,
          colorHex: v.colorHex,
          inStock: true,
          priceOverride: null,
        },
        create: {
          productId: product.id,
          sku: v.sku,
          size: v.size,
          color: v.color,
          colorHex: v.colorHex,
          inStock: true,
          priceOverride: null,
        },
      });
      upsertedVariants.push(vRes);
    }

    // D. Idempotent Image Replacement
    await prisma.productImage.deleteMany({
      where: { productId: product.id },
    });
    const imagesData = buildImportedProductImages(product.id, product.name, p.images);
    await prisma.productImage.createMany({
      data: imagesData,
    });

    // E. Upsert Size Assignments
    for (const sizeName of ['S', 'M', 'L', 'XL', '2XL', '3XL']) {
      const sizeId = sizeMap[sizeName];
      await prisma.productSizeAssignment.upsert({
        where: {
          productId_sizeId: {
            productId: product.id,
            sizeId,
          },
        },
        update: {},
        create: {
          productId: product.id,
          sizeId,
        },
      });
    }

    // F. Upsert Color Assignments
    for (const colorName of ['Black', 'Brown', 'Tan']) {
      const colorId = colorMap[colorName];
      await prisma.productColorAssignment.upsert({
        where: {
          productId_colorId: {
            productId: product.id,
            colorId,
          },
        },
        update: {},
        create: {
          productId: product.id,
          colorId,
        },
      });
    }

    const result = {
      id: product.id,
      sku: product.sku,
      slug: product.slug,
      name: product.name,
      priceEur: p.assignedPriceEur,
      variantsCount: upsertedVariants.length,
      imagesCount: imagesData.length,
      primaryImage: imagesData[0]?.url,
    };

    stats.productsUpserted += 1;
    stats.variantsUpserted += result.variantsCount;
    stats.imagesUpserted += result.imagesCount;
    stats.pricesUpserted += 2; // GLOBAL + IT
    stats.sizeAssignmentsUpserted += 6;
    stats.colorAssignmentsUpserted += 3;

    productResults.push(result);
    console.log(`  -> Completed: ${result.name} | Variants: ${result.variantsCount} | Images: ${result.imagesCount} | EUR Price: €${result.priceEur}`);
  }

  console.log('\n=== IMPORT COMPLETE ===');
  console.log(JSON.stringify(stats, null, 2));

  // Save execution result log
  fs.writeFileSync('scratch/import_execution_results.json', JSON.stringify({ stats, productResults, timestamp: new Date().toISOString() }, null, 2));

  await prisma.$disconnect();
  return { stats, productResults };
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  runImport()
    .then(() => {
      console.log('Script execution finished successfully.');
      process.exit(0);
    })
    .catch((err) => {
      console.error('Script execution failed:', err);
      process.exit(1);
    });
}
