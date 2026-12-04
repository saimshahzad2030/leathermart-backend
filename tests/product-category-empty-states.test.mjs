import test from 'node:test';
import assert from 'node:assert/strict';
import { ProductService } from '../src/services/product.service.js';
import { prisma } from '../src/lib/prisma.js';

function withMockedPrisma(overrides, fn) {
  const originals = {};
  for (const [model, methods] of Object.entries(overrides)) {
    originals[model] = {};
    for (const [method, impl] of Object.entries(methods)) {
      originals[model][method] = prisma[model][method];
      prisma[model][method] = impl;
    }
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [model, methods] of Object.entries(originals)) {
        for (const [method, orig] of Object.entries(methods)) {
          prisma[model][method] = orig;
        }
      }
    });
}

test('listProducts returns CATEGORY_NOT_FOUND when category does not exist', async () => {
  await withMockedPrisma(
    {
      product: {
        findMany: async () => [],
        count: async () => 0,
      },
      category: {
        findFirst: async () => null,
      },
    },
    async () => {
      const result = await ProductService.listProducts(
        { category: 'nonexistent-category', gender: 'men' },
        true
      );
      assert.deepEqual(result.products, []);
      assert.equal(result.pagination.totalCount, 0);
      assert.equal(result.emptyState, 'CATEGORY_NOT_FOUND');
      assert.equal(result.category, null);
    }
  );
});

test('listProducts returns EMPTY_CATEGORY with category metadata when category exists but has 0 products', async () => {
  const mockCategory = {
    id: 'cat-1',
    slug: 'aviator-jackets',
    name: 'Aviator Jackets',
    subtitle: 'Shearling-lined heritage',
    description: 'Handcrafted shearling aviator jackets.',
    heroImage: 'https://cdn.example.com/aviator-hero.jpg',
  };

  await withMockedPrisma(
    {
      product: {
        findMany: async () => [],
        count: async () => 0,
      },
      category: {
        findFirst: async () => mockCategory,
      },
    },
    async () => {
      const result = await ProductService.listProducts(
        { category: 'aviator-jackets', gender: 'women' },
        true
      );
      assert.deepEqual(result.products, []);
      assert.equal(result.pagination.totalCount, 0);
      assert.equal(result.emptyState, 'EMPTY_CATEGORY');
      assert.deepEqual(result.category, mockCategory);
    }
  );
});

test('listProducts preserves normal response when products exist', async () => {
  const mockProduct = {
    id: 'prod-1',
    slug: 'classic-biker',
    name: 'Classic Biker',
    price: 590,
    isPublished: true,
    images: [],
    variants: [],
    reviews: [],
    regionalPrices: [],
    category: { id: 'c1', slug: 'biker', name: 'Biker' },
    collection: null,
  };

  await withMockedPrisma(
    {
      product: {
        findMany: async () => [mockProduct],
        count: async () => 1,
      },
      productVariant: {
        findMany: async () => [],
      },
    },
    async () => {
      const result = await ProductService.listProducts(
        { category: 'biker', gender: 'men' },
        true
      );
      assert.equal(result.products.length, 1);
      assert.equal(result.pagination.totalCount, 1);
      assert.equal('emptyState' in result, false);
      assert.equal('category' in result, false);
    }
  );
});
