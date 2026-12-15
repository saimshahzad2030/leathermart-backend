import { describe, it, expect, vi, beforeEach } from 'vitest';
import { prisma } from '../src/lib/prisma.js';
import { PolicyService } from '../src/services/policy.service.js';
import { TranslationService, computeTranslatableSourceHash } from '../src/services/translation.service.js';
import { mapProduct } from '../src/utils/mapper.js';

describe('Automatic DeepL Italian Translation for Product Policies', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('1. Policy creation automatically translates name, description, and bulletPoints[] to Italian', async () => {
    const createdRow = {
      id: 'pol-1',
      name: 'Lifetime Craftsmanship Warranty',
      slug: 'lifetime-craftsmanship-warranty',
      description: 'Covers stitching and hardware.',
      bulletPoints: ['Free seam repair', 'Original hardware replacement'],
      sortOrder: 0,
      isActive: true,
      translationsIt: null,
      itSourceHash: null,
      translationStatus: 'pending',
      translationError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      _count: { productPolicies: 0 },
    };

    vi.spyOn(prisma.productPolicy, 'findFirst').mockResolvedValueOnce(null);
    vi.spyOn(prisma.productPolicy, 'create').mockResolvedValueOnce(createdRow);
    vi.spyOn(prisma.productPolicy, 'findUnique').mockResolvedValueOnce(createdRow);

    const previewSpy = vi
      .spyOn(TranslationService, 'generateItalianPreview')
      .mockResolvedValueOnce({
        resourceType: 'policy',
        sourceLang: 'en',
        targetLang: 'it',
        provider: 'deepl',
        sourceHash: 'h1',
        translatedFields: {
          name: 'Garanzia a Vita Artigianale',
          description: 'Copre cuciture e ferramenta.',
          bulletPoints: ['Riparazione gratuita delle cuciture', 'Sostituzione ferramenta originale'],
        },
      });

    vi.spyOn(prisma.productPolicy, 'update').mockImplementationOnce(async ({ data }) => ({
      ...createdRow,
      ...data,
    }));

    const result = await PolicyService.createPolicy({
      name: 'Lifetime Craftsmanship Warranty',
      description: 'Covers stitching and hardware.',
      bulletPoints: ['Free seam repair', 'Original hardware replacement'],
    });

    expect(previewSpy).toHaveBeenCalledTimes(1);
    expect(result.name).toBe('Lifetime Craftsmanship Warranty'); // English preserved
    expect(result.translationsIt).toEqual({
      name: 'Garanzia a Vita Artigianale',
      description: 'Copre cuciture e ferramenta.',
      bulletPoints: ['Riparazione gratuita delle cuciture', 'Sostituzione ferramenta originale'],
    });
    expect(result.translationStatus).toBe('translated');
    expect(result.translationError).toBeNull();
  });

  it('2 & 3. Policy update refreshes Italian when changed and skips DeepL when unchanged', async () => {
    const baseRow = {
      id: 'pol-1',
      name: '30-Day Returns',
      slug: '30-day-returns',
      description: 'Easy returns within 30 days.',
      bulletPoints: ['Unused condition'],
      sortOrder: 0,
      isActive: true,
      translationsIt: {
        name: 'Resi entro 30 giorni',
        description: 'Resi facili entro 30 giorni.',
        bulletPoints: ['Condizioni non usate'],
      },
      itSourceHash: computeTranslatableSourceHash('policy', {
        name: '30-Day Returns',
        description: 'Easy returns within 30 days.',
        bulletPoints: ['Unused condition'],
      }),
      translationStatus: 'translated',
      translationError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      _count: { productPolicies: 2 },
    };

    // Unchanged update -> skips DeepL
    vi.spyOn(prisma.productPolicy, 'findUnique')
      .mockResolvedValueOnce(baseRow)
      .mockResolvedValueOnce(baseRow);
    vi.spyOn(prisma.productPolicy, 'update').mockResolvedValueOnce(baseRow);
    const previewSpy = vi.spyOn(TranslationService, 'generateItalianPreview');

    const unchangedRes = await PolicyService.updatePolicy('pol-1', { sortOrder: 1 });
    expect(previewSpy).not.toHaveBeenCalled();
    expect(unchangedRes.translationStatus).toBe('translated');

    // Changed description -> refreshes DeepL
    const changedRow = { ...baseRow, description: 'Free returns within 30 days.' };
    vi.spyOn(prisma.productPolicy, 'findUnique')
      .mockResolvedValueOnce(baseRow)
      .mockResolvedValueOnce(changedRow);
    vi.spyOn(prisma.productPolicy, 'update')
      .mockResolvedValueOnce(changedRow)
      .mockImplementationOnce(async ({ data }) => ({ ...changedRow, ...data }));

    previewSpy.mockResolvedValueOnce({
      resourceType: 'policy',
      sourceLang: 'en',
      targetLang: 'it',
      provider: 'deepl',
      sourceHash: 'h2',
      translatedFields: {
        name: 'Resi entro 30 giorni',
        description: 'Resi gratuiti entro 30 giorni.',
        bulletPoints: ['Condizioni non usate'],
      },
    });

    const updatedRes = await PolicyService.updatePolicy('pol-1', {
      description: 'Free returns within 30 days.',
    });
    expect(previewSpy).toHaveBeenCalledTimes(1);
    expect(updatedRes.translationsIt.description).toBe('Resi gratuiti entro 30 giorni.');
  });

  it('4 & 5. Translation failure preserves English policy and retryPolicyTranslation succeeds without duplicating', async () => {
    const createdRow = {
      id: 'pol-fail',
      name: 'Insured Express Shipping',
      slug: 'insured-express-shipping',
      description: 'DHL Express worldwide.',
      bulletPoints: [],
      sortOrder: 0,
      isActive: true,
      translationsIt: null,
      itSourceHash: null,
      translationStatus: 'pending',
      translationError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      _count: { productPolicies: 0 },
    };

    vi.spyOn(prisma.productPolicy, 'findFirst').mockResolvedValueOnce(null);
    vi.spyOn(prisma.productPolicy, 'create').mockResolvedValueOnce(createdRow);
    vi.spyOn(prisma.productPolicy, 'findUnique')
      .mockResolvedValueOnce(createdRow) // create autoTranslate
      .mockResolvedValueOnce({ ...createdRow, translationStatus: 'failed' }); // retry

    const previewSpy = vi
      .spyOn(TranslationService, 'generateItalianPreview')
      .mockRejectedValueOnce(new Error('DeepL 456 quota exceeded'))
      .mockResolvedValueOnce({
        resourceType: 'policy',
        sourceLang: 'en',
        targetLang: 'it',
        provider: 'deepl',
        sourceHash: 'h3',
        translatedFields: {
          name: 'Spedizione Express Assicurata',
          description: 'DHL Express in tutto il mondo.',
        },
      });

    vi.spyOn(prisma.productPolicy, 'update')
      .mockImplementationOnce(async ({ data }) => ({ ...createdRow, ...data }))
      .mockImplementationOnce(async ({ data }) => ({ ...createdRow, ...data }));

    const failedResult = await PolicyService.createPolicy({
      name: 'Insured Express Shipping',
      description: 'DHL Express worldwide.',
    });
    expect(failedResult.name).toBe('Insured Express Shipping');
    expect(failedResult.translationStatus).toBe('failed');
    expect(failedResult.translationError).toContain('DeepL 456 quota exceeded');

    const retried = await PolicyService.retryPolicyTranslation('pol-fail');
    expect(previewSpy).toHaveBeenCalledTimes(2);
    expect(retried.translated).toBe(true);
    expect(retried.policy.translationStatus).toBe('translated');
    expect(retried.policy.translationsIt.name).toBe('Spedizione Express Assicurata');
  });

  it('6. Shared policies attached via ensurePoliciesTranslated deduplicate and skip already-current policies', async () => {
    const currentHash = computeTranslatableSourceHash('policy', {
      name: 'Current Policy',
      description: 'Desc',
      bulletPoints: [],
    });
    const currentRow = {
      id: 'pol-cur',
      name: 'Current Policy',
      description: 'Desc',
      bulletPoints: [],
      translationsIt: { name: 'Politica Attuale', description: 'Desc IT' },
      itSourceHash: currentHash,
      translationStatus: 'translated',
      _count: { productPolicies: 3 },
    };

    vi.spyOn(prisma.productPolicy, 'findUnique').mockResolvedValueOnce(currentRow);
    const previewSpy = vi.spyOn(TranslationService, 'generateItalianPreview');

    await PolicyService.ensurePoliciesTranslated(['pol-cur', 'pol-cur']);
    expect(previewSpy).not.toHaveBeenCalled();
  });

  it('7 & 8. Public listPolicies and mapProduct resolve Italian policies with English fallback and strip metadata', async () => {
    const policyRow = {
      id: 'pol-pub',
      name: 'Leather Care',
      slug: 'leather-care',
      description: 'Store away from heat.',
      bulletPoints: ['Use cedar hanger', 'Avoid direct sun'],
      sortOrder: 0,
      isActive: true,
      translationsIt: {
        name: 'Cura della Pelle',
        description: 'Conservare lontano da fonti di calore.',
        bulletPoints: ['Usa gruccia in cedro', ''], // item 2 empty -> EN fallback
      },
      itSourceHash: 'hash-pub',
      translationStatus: 'translated',
      translationError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      _count: { productPolicies: 1 },
    };

    vi.spyOn(prisma.productPolicy, 'findMany').mockResolvedValueOnce([policyRow]);
    const publicIt = await PolicyService.listPolicies({}, true, 'it');
    expect(publicIt[0].name).toBe('Cura della Pelle');
    expect(publicIt[0].bulletPoints).toEqual(['Usa gruccia in cedro', 'Avoid direct sun']);
    expect(publicIt[0].itSourceHash).toBeUndefined();
    expect(publicIt[0].translationsIt).toBeUndefined();
    expect(publicIt[0].translationStatus).toBeUndefined();

    const mappedProductIt = mapProduct(
      {
        id: 'prod-1',
        sku: 'SKU-1',
        slug: 'milano',
        name: 'Milano',
        description: 'Desc',
        price: 500,
        isPublished: true,
        images: [],
        variants: [],
        policyAssignments: [{ sortOrder: 1, policy: policyRow }],
      },
      'GLOBAL',
      'it'
    );
    expect(mappedProductIt.policies[0].name).toBe('Cura della Pelle');
    expect(mappedProductIt.policies[0].bulletPoints).toEqual([
      'Usa gruccia in cedro',
      'Avoid direct sun',
    ]);
    expect(mappedProductIt.policies[0].translationsIt).toBeUndefined();
  });
});
