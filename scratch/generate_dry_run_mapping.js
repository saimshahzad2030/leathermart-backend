import fs from 'fs';
import path from 'path';

function parseCSV(text) {
  const rows = [];
  let currentRow = [];
  let currentField = '';
  let insideQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const nextChar = text[i + 1];

    if (char === '"') {
      if (insideQuotes && nextChar === '"') {
        currentField += '"';
        i++;
      } else {
        insideQuotes = !insideQuotes;
      }
    } else if (char === ',' && !insideQuotes) {
      currentRow.push(currentField);
      currentField = '';
    } else if ((char === '\r' || char === '\n') && !insideQuotes) {
      if (char === '\r' && nextChar === '\n') i++;
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += char;
    }
  }

  if (currentField || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  return rows;
}

function slugify(text) {
  return text
    .toString()
    .toLowerCase()
    .trim()
    .replace(/’/g, '')
    .replace(/'/g, '')
    .replace(/[–—]/g, '-')
    .replace(/[^a-z0-9 -]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
}

// Persisted or deterministic price assignments in EUR
// Top Grain: €890 - €1,080 | Genuine Leather: €690 - €840
const DETERMINISTIC_PRICES = {
  // 1. Asymmetric Biker
  '3198': { price: 950.0, sku: 'AVM-M-ABK-01-TG', slug: 'mens-asymmetric-biker-leather-jacket-top-grain' },
  '3232': { price: 720.0, sku: 'AVM-M-ABK-02-GL', slug: 'mens-asymmetric-biker-leather-jacket-genuine-leather' },

  // 2. Hooded Biker
  '3251': { price: 1050.0, sku: 'AVM-M-HBK-03-TG', slug: 'mens-hooded-biker-leather-jacket-top-grain' },
  '3283': { price: 780.0, sku: 'AVM-M-HBK-04-GL', slug: 'mens-hooded-biker-leather-jacket-genuine-leather' },

  // 3. Asymmetric Classic Biker
  '3317': { price: 980.0, sku: 'AVM-M-CBK-05-TG', slug: 'mens-asymmetric-classic-biker-jacket-top-grain' },
  '3354': { price: 750.0, sku: 'AVM-M-CBK-06-GL', slug: 'mens-asymmetric-classic-biker-jacket-genuine-leather' },

  // 4. Classic Shirt-Collar
  '3373': { price: 890.0, sku: 'AVM-M-SCL-07-TG', slug: 'mens-classic-shirt-collar-leather-jacket-top-grain' },
  '3405': { price: 690.0, sku: 'AVM-M-SCL-08-GL', slug: 'mens-classic-shirt-collar-leather-jacket-genuine-leather' },

  // 5. Cafe Racer Band-Collar
  '3424': { price: 920.0, sku: 'AVM-M-CRB-09-TG', slug: 'mens-cafe-racer-band-collar-leather-jacket-top-grain' },
  '3457': { price: 710.0, sku: 'AVM-M-CRB-10-GL', slug: 'mens-cafe-racer-band-collar-leather-jacket-genuine-leather' },

  // 6. Leather Bomber
  '3476': { price: 940.0, sku: 'AVM-M-BMB-11-TG', slug: 'mens-leather-bomber-jacket-top-grain' },
  '3511': { price: 730.0, sku: 'AVM-M-BMB-12-GL', slug: 'mens-leather-bomber-jacket-genuine-leather' },

  // 7. Leather Trucker
  '3530': { price: 760.0, sku: 'AVM-M-TRK-13-GL', slug: 'mens-leather-trucker-jacket-genuine-leather' },
  '3561': { price: 990.0, sku: 'AVM-M-TRK-14-TG', slug: 'mens-leather-trucker-jacket-top-grain' },
};

function main() {
  const csvPath = 'data/wc-product-export-29-11-2026-1795966761643.csv';
  const raw = fs.readFileSync(csvPath, 'utf8');
  const clean = raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw;
  const rows = parseCSV(clean);
  const headers = rows[0];
  const colIdx = {};
  headers.forEach((h, i) => (colIdx[h.trim()] = i));

  const dataRows = rows.slice(1).filter(r => r.length > 1 && r[0]);

  const parents = [];
  const variationsByParent = {};

  for (const r of dataRows) {
    const id = r[colIdx['ID']];
    const type = r[colIdx['Type']];
    const parentId = r[colIdx['Parent']];

    if (type === 'variable') {
      parents.push({
        wcId: id,
        name: r[colIdx['Name']],
        categories: r[colIdx['Categories']],
        shortDesc: r[colIdx['Short description']],
        description: r[colIdx['Description']],
        images: r[colIdx['Images']],
        position: r[colIdx['Position']],
        attributesRaw: r[colIdx['Swatches Attributes']],
      });
      variationsByParent[id] = [];
    } else if (type === 'variation') {
      const cleanParentId = parentId ? parentId.replace(/^id:/, '').trim() : '';
      const varObj = {
        wcId: id,
        name: r[colIdx['Name']],
        parentId: cleanParentId,
        regularPrice: r[colIdx['Regular price']],
        image: r[colIdx['Images']],
        attr1Name: r[colIdx['Attribute 1 name']],
        attr1Value: r[colIdx['Attribute 1 value(s)']],
        attr2Name: r[colIdx['Attribute 2 name']],
        attr2Value: r[colIdx['Attribute 2 value(s)']],
      };
      if (variationsByParent[cleanParentId]) {
        variationsByParent[cleanParentId].push(varObj);
      }
    }
  }

  // Summary object
  const dryRunReport = {
    totalParentProducts: parents.length,
    totalVariations: 0,
    totalImages: 0,
    targetDatabase: {
      projectRef: 'vkgxxzwridblughncypm',
      host: 'aws-0-ap-northeast-2.pooler.supabase.com:6543',
      environment: 'staging',
    },
    categories: [
      { name: "Men's Leather Jackets", slug: "mens-leather-jackets", type: "parent" },
      { name: "Genuine Leather", slug: "genuine-leather-mens", type: "leaf", parentSlug: "mens-leather-jackets" },
      { name: "Top Grain Leather", slug: "top-grain-leather-mens", type: "leaf", parentSlug: "mens-leather-jackets" },
    ],
    sizes: {
      reusedExisting: [
        { id: 'aca02dd4-3387-435d-93e6-262f81379810', name: 'S', slug: 's' },
        { id: '1be3b8fa-d6ef-4e7a-bf0c-6b246a8b8df8', name: 'M', slug: 'm' },
        { id: '24c0cd92-84f1-4dd0-b5f4-344707bc0d58', name: 'L', slug: 'l' },
        { id: 'd443de95-1b8f-4505-bd3b-28e7db2dc3db', name: 'XL', slug: 'xl' },
      ],
      newToCreate: [
        { name: '2XL', slug: '2xl', sortOrder: 12 },
        { name: '3XL', slug: '3xl', sortOrder: 13 },
      ],
    },
    colors: {
      reusedExisting: [
        { id: '39847e15-73a2-433e-9293-f7893f5d47f4', name: 'Black', slug: 'black', hex: '#11100F' },
      ],
      newToCreate: [
        { name: 'Brown', slug: 'brown', hex: '#4a2e1b', sortOrder: 6 },
        { name: 'Tan', slug: 'tan', hex: '#d2b48c', sortOrder: 7 },
      ],
    },
    pricingArchitecture: {
      primaryPriceField: 'Product.price (EUR)',
      regionalPrices: [
        { regionCode: 'GLOBAL', currency: 'EUR' },
        { regionCode: 'IT', currency: 'EUR' },
      ],
      pkrRecordsCreated: false,
      currencyConversionPerformed: false,
      variantPriceOverride: null,
    },
    products: [],
  };

  const COLOR_HEX_MAP = {
    Black: '#11100F',
    Brown: '#4a2e1b',
    Tan: '#d2b48c',
  };

  const COLOR_CODE_MAP = {
    Black: 'BLK',
    Brown: 'BRN',
    Tan: 'TAN',
  };

  for (const p of parents) {
    const pConf = DETERMINISTIC_PRICES[p.wcId];
    if (!pConf) {
      throw new Error(`Missing price configuration for WooCommerce ID ${p.wcId}`);
    }

    const isTopGrain = p.name.toLowerCase().includes('top grain') || p.categories.toLowerCase().includes('top grain');
    const categorySlug = isTopGrain ? 'top-grain-leather-mens' : 'genuine-leather-mens';
    const categoryLabel = isTopGrain ? 'Top Grain Leather' : 'Genuine Leather';
    const leatherType = isTopGrain ? '100% Premium Top Grain Cowhide Leather' : '100% Genuine Cowhide Leather';

    // Deduplicate images
    const rawImgs = p.images ? p.images.split(',').map(s => s.trim()).filter(Boolean) : [];
    const uniqueImgs = Array.from(new Set(rawImgs));
    dryRunReport.totalImages += uniqueImgs.length;

    const rawVars = variationsByParent[p.wcId] || [];
    dryRunReport.totalVariations += rawVars.length;

    const mappedVariations = [];
    const availableSizes = new Set();
    const availableColors = new Set();

    for (const v of rawVars) {
      let size = '';
      let color = '';
      if (v.attr1Name && v.attr1Name.toLowerCase() === 'size') size = v.attr1Value;
      if (v.attr2Name && v.attr2Name.toLowerCase() === 'size') size = v.attr2Value;
      if (v.attr1Name && v.attr1Name.toLowerCase() === 'color') color = v.attr1Value;
      if (v.attr2Name && v.attr2Name.toLowerCase() === 'color') color = v.attr2Value;

      if (!size || !color) {
        const parts = v.name.split(' - ').pop().split(',').map(s => s.trim());
        for (const pt of parts) {
          if (['S', 'M', 'L', 'XL', '2XL', '3XL'].includes(pt)) size = pt;
          if (['Black', 'Brown', 'Tan'].includes(pt)) color = pt;
        }
      }

      // WooCommerce edge-case: variation 3199 and 3233 omitted the Size dropdown ("Any Size" / blank)
      // while having color = Black. The rest of the matrix has 2XL Brown and 2XL Tan,
      // confirming this variation represents the 2XL Black variant.
      if (!size && (v.wcId === '3199' || v.wcId === '3233')) {
        size = '2XL';
      }

      availableSizes.add(size);
      availableColors.add(color);

      const colorCode = COLOR_CODE_MAP[color] || 'COL';
      const variantSku = `${pConf.sku}-${colorCode}-${size}`;

      mappedVariations.push({
        wcId: v.wcId,
        sku: variantSku,
        size,
        color,
        colorHex: COLOR_HEX_MAP[color] || '#11100F',
        inStock: true,
        priceOverride: null, // Inherits parent EUR price
        effectivePriceEur: pConf.price,
      });
    }

    dryRunReport.products.push({
      wcId: p.wcId,
      name: p.name,
      sku: pConf.sku,
      slug: pConf.slug,
      assignedPriceEur: pConf.price,
      categorySlug,
      categoryLabel,
      leatherType,
      tagline: p.shortDesc ? p.shortDesc.slice(0, 160) : p.name,
      description: p.description || p.shortDesc || p.name,
      imagesCount: uniqueImgs.length,
      images: uniqueImgs,
      primaryImage: uniqueImgs[0] || null,
      hoverImage: uniqueImgs[1] || null,
      variationCount: mappedVariations.length,
      availableSizes: Array.from(availableSizes),
      availableColors: Array.from(availableColors).map(c => ({ name: c, hex: COLOR_HEX_MAP[c] })),
      variations: mappedVariations,
    });
  }

  // Save the full mapping file
  fs.writeFileSync('data/woocommerce_import_mapping.json', JSON.stringify(dryRunReport, null, 2));
  console.log('Dry run complete. Report saved to data/woocommerce_import_mapping.json');
  console.log(`Summary:`);
  console.log(`  Total Parent Products: ${dryRunReport.totalParentProducts}`);
  console.log(`  Total Variations: ${dryRunReport.totalVariations}`);
  console.log(`  Total Unique Images: ${dryRunReport.totalImages}`);
}

main();

