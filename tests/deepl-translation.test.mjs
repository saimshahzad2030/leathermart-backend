import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DeepLProvider,
  TranslationService,
  computeTranslatableSourceHash,
} from '../src/services/translation.service.js';

test('DeepLProvider sends DeepL-Auth-Key header and translates allowlisted fields', async () => {
  let capturedUrl = null;
  let capturedHeaders = null;
  let capturedBody = null;

  const mockFetch = async (url, opts) => {
    capturedUrl = url;
    capturedHeaders = opts.headers;
    capturedBody = JSON.parse(opts.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        translations: [{ text: 'Pelle Italiana' }, { text: 'Scopri' }],
      }),
    };
  };

  const provider = new DeepLProvider({
    apiKey: 'secret-test-key',
    baseUrl: 'https://api-free.deepl.com',
    fetchImpl: mockFetch,
  });

  const result = await TranslationService.generateItalianPreview(
    {
      resourceType: 'landing_section',
      fields: {
        title: 'Italian Leather',
        primaryCtaLabel: 'Discover',
        primaryCtaHref: '/shop',
        backgroundImage: 'https://cdn.example.com/hero.jpg',
        sku: 'SHOULD-NOT-TRANSLATE',
      },
    },
    provider
  );

  assert.equal(capturedUrl, 'https://api-free.deepl.com/v2/translate');
  assert.equal(capturedHeaders.Authorization, 'DeepL-Auth-Key secret-test-key');
  assert.deepEqual(capturedBody.text, ['Italian Leather', 'Discover']);
  assert.equal(result.translatedFields.title, 'Pelle Italiana');
  assert.equal(result.translatedFields.primaryCtaLabel, 'Scopri');
  assert.equal('primaryCtaHref' in result.translatedFields, false);
  assert.equal('sku' in result.translatedFields, false);
  assert.equal(JSON.stringify(result).includes('secret-test-key'), false);
});

test('computeTranslatableSourceHash ignores non-translatable fields', () => {
  const h1 = computeTranslatableSourceHash('product', {
    name: 'Biker Jacket',
    price: 590,
    sku: 'BK-01',
  });
  const h2 = computeTranslatableSourceHash('product', {
    name: 'Biker Jacket',
    price: 650,
    sku: 'BK-02',
  });
  assert.equal(h1, h2);
});

test('DeepLProvider handles 456 quota exhaustion, malformed JSON, and timeouts without leaking key', async () => {
  const quotaProvider = new DeepLProvider({
    apiKey: 'secret-test-key',
    fetchImpl: async () => ({ ok: false, status: 456 }),
  });
  await assert.rejects(
    () => quotaProvider.translateTexts(['Hello']),
    (err) => err.statusCode === 429 && err.errorCode === 'ERR_TRANSLATION_QUOTA_EXCEEDED' && !err.message.includes('secret-test-key')
  );

  const malformedProvider = new DeepLProvider({
    apiKey: 'secret-test-key',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ unexpected: true }) }),
  });
  await assert.rejects(
    () => malformedProvider.translateTexts(['Hello']),
    { statusCode: 502, errorCode: 'ERR_TRANSLATION_MALFORMED_RESPONSE' }
  );

  const timeoutProvider = new DeepLProvider({
    apiKey: 'secret-test-key',
    fetchImpl: async () => {
      throw new Error('AbortError');
    },
  });
  await assert.rejects(
    () => timeoutProvider.translateTexts(['Hello']),
    { statusCode: 502, errorCode: 'ERR_TRANSLATION_PROVIDER_UNAVAILABLE' }
  );
});

test('TranslationService rejects unsupported language pairs', async () => {
  await assert.rejects(
    () =>
      TranslationService.generateItalianPreview({
        resourceType: 'product',
        sourceLang: 'en',
        targetLang: 'de',
        fields: { name: 'Jacket' },
      }),
    { statusCode: 400, errorCode: 'ERR_UNSUPPORTED_LANGUAGE_PAIR' }
  );
});

import { prisma } from '../src/lib/prisma.js';
import {
  productTranslationItSchema,
  categoryTranslationItSchema,
} from '../src/validators/translation.validator.js';

test('Phase 3G: saveProductTranslationIt and saveCategoryTranslationIt persist IT and sourceHash without mutating English', async () => {
  assert.equal(productTranslationItSchema.safeParse({ name: 'Giacca', price: 999 }).success, false);
  assert.equal(categoryTranslationItSchema.safeParse({ name: 'Giacche', slug: 'hacked' }).success, false);

  const origProdFind = prisma.product.findUnique;
  const origProdUpdate = prisma.product.update;
  const origCatFind = prisma.category.findUnique;
  const origCatUpdate = prisma.category.update;

  try {
    prisma.product.findUnique = async () => null;
    await assert.rejects(
      () => TranslationService.saveProductTranslationIt('11111111-1111-4111-8111-111111111111', { name: 'Giacca' }),
      { statusCode: 404 }
    );

    let capturedProdUpdate = null;
    prisma.product.findUnique = async () => ({
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Biker Jacket',
      tagline: 'Iconic',
      description: 'Full-grain leather.',
      editorialQuote: null,
      seoTitle: null,
      seoDescription: null,
    });
    prisma.product.update = async ({ data }) => {
      capturedProdUpdate = data;
      return { id: '11111111-1111-4111-8111-111111111111', ...data, updatedAt: new Date() };
    };

    const prodRes = await TranslationService.saveProductTranslationIt(
      '11111111-1111-4111-8111-111111111111',
      { name: 'Giacca Biker' }
    );
    assert.equal(prodRes.translationsIt.name, 'Giacca Biker');
    assert.equal(typeof prodRes.itSourceHash, 'string');
    assert.equal('name' in capturedProdUpdate, false);

    prisma.category.findUnique = async () => ({
      id: '22222222-2222-4222-8222-222222222222',
      name: 'Biker',
      subtitle: 'Classic',
      description: 'Mens biker',
      seoTitle: null,
      seoDescription: null,
    });
    prisma.category.update = async ({ data }) => ({
      id: '22222222-2222-4222-8222-222222222222',
      ...data,
      updatedAt: new Date(),
    });
    const catRes = await TranslationService.saveCategoryTranslationIt(
      '22222222-2222-4222-8222-222222222222',
      { name: 'Moto' }
    );
    assert.equal(catRes.translationsIt.name, 'Moto');
    assert.equal(typeof catRes.itSourceHash, 'string');
  } finally {
    prisma.product.findUnique = origProdFind;
    prisma.product.update = origProdUpdate;
    prisma.category.findUnique = origCatFind;
    prisma.category.update = origCatUpdate;
  }
});

import { mapProduct } from '../src/utils/mapper.js';

test('Phase 3H: mapProduct merges published IT translations with field-level EN fallback and never leaks itSourceHash', () => {
  const baseProduct = {
    id: '11111111-1111-4111-8111-111111111111',
    sku: 'BK-01',
    slug: 'biker-jacket',
    name: 'Biker Jacket',
    tagline: 'Handcrafted',
    description: 'Full-grain leather.',
    price: 590,
    isPublished: true,
    translationsIt: { name: 'Giacca Biker' },
    itSourceHash: 'secret-hash',
    images: [],
    variants: [],
    regionalPrices: [],
  };

  const itMapped = mapProduct(baseProduct, 'GLOBAL', 'it');
  assert.equal(itMapped.name, 'Giacca Biker');
  assert.equal(itMapped.tagline, 'Handcrafted');
  assert.equal(itMapped.slug, 'biker-jacket');
  assert.equal('itSourceHash' in itMapped, false);

  const enMapped = mapProduct(baseProduct, 'GLOBAL', 'en');
  assert.equal(enMapped.name, 'Biker Jacket');
});

import { mapCategory } from '../src/utils/mapper.js';

test('Phase 3H Completion: mapCategory merges published IT translations with EN fallback and excludes unpublished/hashes', () => {
  const cat = {
    id: '22222222-2222-4222-8222-222222222222',
    slug: 'biker-jackets',
    name: 'Biker Jackets',
    subtitle: 'Iconic silhouettes',
    description: 'Handcrafted in Italy.',
    isPublished: true,
    translationsIt: { name: 'Giacche Biker' },
    itSourceHash: 'secret-hash',
  };

  const itCat = mapCategory(cat, 0, 'it');
  assert.equal(itCat.name, 'Giacche Biker');
  assert.equal(itCat.subtitle, 'Iconic silhouettes');
  assert.equal('itSourceHash' in itCat, false);

  const unpubCat = mapCategory({ ...cat, isPublished: false }, 0, 'it');
  assert.equal(unpubCat.name, 'Biker Jackets');
});

import { resolveRequestLocale } from '../src/utils/mapper.js';

test('Phase 3J: resolveRequestLocale handles ?locale=it, x-locale: it, missing, and unsupported locales', () => {
  assert.equal(resolveRequestLocale({ query: { locale: 'it' }, headers: {} }), 'it');
  assert.equal(resolveRequestLocale({ query: {}, headers: { 'x-locale': 'it' } }), 'it');
  assert.equal(resolveRequestLocale({ query: {}, headers: {} }), 'en');
  assert.equal(resolveRequestLocale({ query: { locale: 'de' }, headers: {} }), 'en');
});

import { ProductService } from '../src/services/product.service.js';

test('Phase 3J Final Fix: searchProducts forwards locale to mapProduct and defaults to en', async () => {
  const origFindMany = prisma.product.findMany;
  try {
    prisma.product.findMany = async () => [
      {
        id: '11111111-1111-4111-8111-111111111111',
        sku: 'BK-01',
        slug: 'biker-jacket',
        name: 'Biker Jacket',
        tagline: 'Handcrafted',
        price: 590,
        isPublished: true,
        translationsIt: { name: 'Giacca Biker' },
        images: [],
        variants: [],
        regionalPrices: [],
      },
    ];

    const itResults = await ProductService.searchProducts('biker', 20, 'GLOBAL', 'it');
    assert.equal(itResults[0].name, 'Giacca Biker');
    assert.equal(itResults[0].tagline, 'Handcrafted');

    const enResults = await ProductService.searchProducts('biker', 20, 'GLOBAL');
    assert.equal(enResults[0].name, 'Biker Jacket');
  } finally {
    prisma.product.findMany = origFindMany;
  }
});
