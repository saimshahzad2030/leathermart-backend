import { describe, it, expect, vi, beforeEach } from 'vitest';
import { prisma } from '../src/lib/prisma.js';
import { TranslationService } from '../src/services/translation.service.js';
import { productTranslationItSchema } from '../src/validators/translation.validator.js';
import { mapProduct } from '../src/utils/mapper.js';

describe('Complete Product Italian Translation Coverage (12 Fields + Arrays)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('TranslationService.generateItalianPreview translates all 12 product fields including specifications[] and careInstructions[] in 1 batch', async () => {
    const providerCalls = [];
    const mockProvider = {
      translateTexts: async (texts) => {
        providerCalls.push(texts);
        return texts.map((t) => `${t} [IT]`);
      },
    };

    const preview = await TranslationService.generateItalianPreview(
      {
        resourceType: 'product',
        fields: {
          name: 'Milano Biker',
          tagline: 'Nappa leather',
          description: 'Full description',
          editorialQuote: 'Crafted in Italy',
          seoTitle: 'Milano SEO',
          seoDescription: 'Milano SEO desc',
          leatherType: 'Full-Grain Calfskin',
          hardware: 'YKK Gunmetal',
          lining: 'Cupro twill',
          modelInfo: 'Model is 185cm',
          specifications: ['Spec 1', 'Spec 2'],
          careInstructions: ['Care 1', 'Care 2'],
        },
      },
      mockProvider
    );

    expect(providerCalls).toHaveLength(1);
    expect(preview.translatedFields.leatherType).toBe('Full-Grain Calfskin [IT]');
    expect(preview.translatedFields.hardware).toBe('YKK Gunmetal [IT]');
    expect(preview.translatedFields.lining).toBe('Cupro twill [IT]');
    expect(preview.translatedFields.modelInfo).toBe('Model is 185cm [IT]');
    expect(preview.translatedFields.specifications).toEqual(['Spec 1 [IT]', 'Spec 2 [IT]']);
    expect(preview.translatedFields.careInstructions).toEqual(['Care 1 [IT]', 'Care 2 [IT]']);
  });

  it('productTranslationItSchema accepts all 12 fields and rejects unknown keys', () => {
    const valid = productTranslationItSchema.safeParse({
      name: 'Giacca',
      leatherType: 'Pelle',
      hardware: 'Metallo',
      lining: 'Fodera',
      modelInfo: 'Modello 185cm',
      specifications: ['Specifica 1'],
      careInstructions: ['Pulizia specialistica'],
    });
    expect(valid.success).toBe(true);

    const invalid = productTranslationItSchema.safeParse({
      name: 'Giacca',
      unknownField: 'nope',
    });
    expect(invalid.success).toBe(false);
  });

  it('saveProductTranslationIt hashes nested specifications[] and careInstructions[]', async () => {
    const base = {
      id: 'prod-1',
      name: 'Milano',
      tagline: 'Tag',
      description: 'Desc',
      editorialQuote: 'Quote',
      seoTitle: 'SEO',
      seoDescription: 'SEO Desc',
      leatherType: 'Nappa',
      hardware: 'YKK',
      lining: 'Cupro',
      modelInfo: '185cm',
      specifications: ['Spec A', 'Spec B'],
      careInstructions: ['Care A'],
    };
    const edited = { ...base, specifications: ['Spec A', 'Spec C'] };

    vi.spyOn(prisma.product, 'findUnique')
      .mockResolvedValueOnce(base)
      .mockResolvedValueOnce(edited);

    vi.spyOn(prisma.product, 'update').mockImplementation(async ({ data }) => ({
      id: 'prod-1',
      translationsIt: data.translationsIt,
      itSourceHash: data.itSourceHash,
      updatedAt: new Date(),
    }));

    const res1 = await TranslationService.saveProductTranslationIt('prod-1', { name: 'Milano IT' });
    const res2 = await TranslationService.saveProductTranslationIt('prod-1', { name: 'Milano IT' });
    expect(res1.itSourceHash).not.toBe(res2.itSourceHash);
  });

  it('mapProduct resolves all 12 Italian fields when locale=it with item-level English fallback', () => {
    const raw = {
      id: 'prod-1',
      sku: 'SKU-1',
      slug: 'milano',
      name: 'Milano EN',
      tagline: 'Tagline EN',
      description: 'Desc EN',
      editorialQuote: 'Quote EN',
      seoTitle: 'SEO EN',
      seoDescription: 'SEO Desc EN',
      leatherType: 'Nappa EN',
      hardware: 'Hardware EN',
      lining: 'Lining EN',
      modelInfo: 'Model EN',
      specifications: ['Spec 1 EN', 'Spec 2 EN'],
      careInstructions: ['Care 1 EN'],
      price: 500,
      isPublished: true,
      images: [],
      variants: [],
      translationsIt: {
        name: 'Milano IT',
        leatherType: 'Nappa IT',
        hardware: 'Ferramenta IT',
        specifications: ['Spec 1 IT', ''], // item 2 empty -> falls back to Spec 2 EN!
        careInstructions: ['Cura 1 IT'],
      },
      itSourceHash: 'hash-1',
    };

    const itMapped = mapProduct(raw, 'GLOBAL', 'it');
    expect(itMapped.name).toBe('Milano IT');
    expect(itMapped.leatherType).toBe('Nappa IT');
    expect(itMapped.hardware).toBe('Ferramenta IT');
    expect(itMapped.lining).toBe('Lining EN'); // untranslated -> EN fallback
    expect(itMapped.specifications).toEqual(['Spec 1 IT', 'Spec 2 EN']);
    expect(itMapped.careInstructions).toEqual(['Cura 1 IT']);
    expect(itMapped.itSourceHash).toBeUndefined(); // never leaked on public mapper!

    const enMapped = mapProduct(raw, 'GLOBAL', 'en');
    expect(enMapped.name).toBe('Milano EN');
    expect(enMapped.specifications).toEqual(['Spec 1 EN', 'Spec 2 EN']);
  });
});

describe('Translation endpoint rate limiter', () => {
  it('permits >20 authenticated bulk translation requests while enforcing configurable 429 abuse protection', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { createTranslationRateLimiter } = await import('../src/middlewares/rateLimiter.js');

    // Verify admin.routes.js wires translationRateLimiter to /translations/generate and keeps authRateLimiter on /auth/login
    const routesSrc = fs.readFileSync(path.resolve('src/routes/admin.routes.js'), 'utf8');
    expect(routesSrc).toMatch(/router\.post\('\/auth\/login',\s*authRateLimiter/);
    expect(routesSrc).toMatch(/router\.post\(\s*'\/translations\/generate',\s*translationRateLimiter/);

    // Simulate Express req/res for 25 allowed requests followed by 429 when max=25
    const limiter = createTranslationRateLimiter({ windowMs: 60_000, max: 25 });
    const runLimiter = (userId) =>
      new Promise((resolve) => {
        const headers = {};
        const req = {
          ip: '127.0.0.1',
          method: 'POST',
          path: '/translations/generate',
          app: { get: () => false },
          user: { id: userId },
          headers: {},
          get: () => undefined,
        };
        const res = {
          statusCode: 200,
          setHeader: (k, v) => {
            headers[k.toLowerCase()] = v;
          },
          set: (k, v) => {
            headers[k.toLowerCase()] = v;
          },
          getHeader: (k) => headers[k.toLowerCase()],
          status: (code) => {
            res.statusCode = code;
            return res;
          },
          json: (body) => resolve({ status: res.statusCode, body, headers }),
        };
        limiter(req, res, () => resolve({ status: 200, body: null, headers }));
      });

    for (let i = 0; i < 25; i++) {
      const out = await runLimiter('admin-bulk-1');
      expect(out.status).toBe(200);
    }

    const blocked = await runLimiter('admin-bulk-1');
    expect(blocked.status).toBe(429);
    expect(blocked.body.errorCode).toBe('ERR_TRANSLATION_RATE_LIMIT');
    expect(blocked.body.message).toMatch(/Translation rate limit exceeded/);
    expect(blocked.headers['retry-after']).toBeDefined();
  });
});
