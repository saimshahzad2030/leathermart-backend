import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  TranslationService,
  DeepLProvider,
  filterAllowlistedFields,
} from '../src/services/translation.service.js';
import { NavigationService } from '../src/services/navigation.service.js';
import { CategoryService } from '../src/services/category.service.js';
import { prisma } from '../src/lib/prisma.js';
import {
  navigationTranslationItSchema,
  footerTranslationItSchema,
} from '../src/validators/translation.validator.js';

describe('Navigation & Footer DeepL Translation Workflow', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    NavigationService.invalidateCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('extracts allowlisted navigation and footer fields while excluding URLs, slugs, and IDs', () => {
    const navFiltered = filterAllowlistedFields('navigation', {
      name: 'MEN',
      ctaText: 'Shop Men',
      departmentLabel: 'Men',
      href: '/men',
      slug: 'men',
      id: '123',
    });
    expect(navFiltered).toEqual({
      name: 'MEN',
      ctaText: 'Shop Men',
      departmentLabel: 'Men',
    });

    const footerFiltered = filterAllowlistedFields('footer', {
      brandDescription: 'Handcrafted Italian leather.',
      infoHeading: 'Information',
      certificationLine: 'AZO-Free',
      href: '/about',
      socialUrl: 'https://instagram.com/auraadorn',
    });
    expect(footerFiltered).toEqual({
      brandDescription: 'Handcrafted Italian leather.',
      infoHeading: 'Information',
      certificationLine: 'AZO-Free',
    });
  });

  it('generates Italian preview for navigation and footer via mocked DeepLProvider without mutating DB', async () => {
    vi.spyOn(DeepLProvider.prototype, 'translateTexts').mockResolvedValue(['UOMO', 'Acquista Uomo']);
    const preview = await TranslationService.generateItalianPreview({
      resourceType: 'navigation',
      fields: { name: 'MEN', ctaText: 'Shop Men', href: '/men' },
    });
    expect(preview.translatedFields).toEqual({ name: 'UOMO', ctaText: 'Acquista Uomo' });
    expect(preview.sourceHash).toBeTruthy();
  });

  it('saveNavigationTranslationIt protects existing Italian translations unless overwrite=true and preserves English fields', async () => {
    vi.spyOn(prisma.navigationMenu, 'findUnique').mockResolvedValue({
      id: 'm1',
      name: 'MEN',
      payload: {
        name: 'MEN',
        href: '/men',
        sortOrder: 0,
        translations_it: { name: 'UOMO' },
      },
    });

    await expect(
      TranslationService.saveNavigationTranslationIt('m1', { name: 'UOMO NEW' }, { overwrite: false })
    ).rejects.toMatchObject({ statusCode: 409, errorCode: 'ERR_TRANSLATION_OVERWRITE_REQUIRED' });

    const updateSpy = vi.spyOn(prisma.navigationMenu, 'update').mockImplementation(async ({ data }) => ({
      id: 'm1',
      menuKey: 'men',
      payload: data.payload,
      updatedAt: new Date(),
    }));

    const saved = await TranslationService.saveNavigationTranslationIt(
      'm1',
      { name: 'UOMO', bottomCtaLabel: 'Acquista Uomo' },
      { overwrite: true }
    );
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(saved.translations_it).toEqual({ name: 'UOMO', bottomCtaLabel: 'Acquista Uomo' });
    expect(saved.it_source_hash).toBeTruthy();
    expect(updateSpy.mock.calls[0][0].data.payload.href).toBe('/men');
    expect(updateSpy.mock.calls[0][0].data.payload.name).toBe('MEN');
  });

  it('saveFooterTranslationIt persists brandDescription and infoHeading in SiteSetting.footer without overwriting English', async () => {
    vi.spyOn(prisma.siteSetting, 'findFirst').mockResolvedValue({
      id: 's1',
      footer: {
        brandDescription: 'Handcrafted leather.',
        infoHeading: 'Information',
      },
    });
    const updateSpy = vi.spyOn(prisma.siteSetting, 'update').mockImplementation(async ({ data }) => ({
      id: 's1',
      footer: data.footer,
      updatedAt: new Date(),
    }));

    const saved = await TranslationService.saveFooterTranslationIt({
      brandDescription: 'Pelle artigianale.',
      infoHeading: 'Informazioni',
    });
    expect(saved.translations_it).toEqual({
      brandDescription: 'Pelle artigianale.',
      infoHeading: 'Informazioni',
    });
    expect(saved.it_source_hash).toBeTruthy();
    expect(updateSpy.mock.calls[0][0].data.footer.brandDescription).toBe('Handcrafted leather.');
  });

  it('getPublicNavigation(undefined, "it") resolves Italian labels while preserving canonical hrefs and English fallback', async () => {
    vi.spyOn(prisma, '$queryRaw').mockResolvedValue([{ count: 1 }]);
    vi.spyOn(CategoryService, 'getDynamicNavigation').mockResolvedValue({});
    vi.spyOn(prisma.navigationMenu, 'findMany').mockResolvedValue([
      {
        id: 'm1',
        menuKey: 'men',
        department: 'men',
        isActive: true,
        isDraft: false,
        payload: {
          name: 'MEN',
          href: '/men',
          sortOrder: 0,
          footerIdentity: { brand: 'AuraAdorn', departmentLabel: 'Men' },
          bottomCta: { label: 'Shop Men', url: '/men', enabled: true },
          translations_it: {
            name: 'UOMO',
            bottomCtaLabel: 'Acquista Uomo',
            footerDepartmentLabel: 'Uomo',
            groups: {
              'outerwear-apparel': {
                title: 'Capospalla',
                items: { '/men/biker-men': 'Giacche Biker' },
              },
            },
          },
        },
        sections: [
          {
            id: 'sec1',
            title: 'Outerwear & Apparel',
            slug: 'outerwear-apparel',
            isActive: true,
            isDraft: false,
            sortOrder: 0,
            items: [
              { id: 'i1', label: 'Biker and Moto Jackets', href: '/men/biker-men', isActive: true, isDraft: false },
              { id: 'i2', label: 'Vests and Waistcoats', href: '/men/vests-men', isActive: true, isDraft: false },
            ],
          },
        ],
        features: [],
      },
    ]);

    const res = await NavigationService.getPublicNavigation(undefined, 'it');
    expect(res.men.label).toBe('UOMO');
    expect(res.men.bottomCta).toEqual({ label: 'Acquista Uomo', url: '/men', enabled: true });
    expect(res.men.footerIdentity).toEqual({ brand: 'AuraAdorn', departmentLabel: 'Uomo' });
    expect(res.men.groups[0].name).toBe('Capospalla');
    expect(res.men.groups[0].items[0]).toMatchObject({ fallbackLabel: 'Giacche Biker', href: '/men/biker-men' });
    // Untranslated item falls back to English
    expect(res.men.groups[0].items[1]).toMatchObject({ fallbackLabel: 'Vests and Waistcoats', href: '/men/vests-men' });
  });

  it('rejects unknown fields in navigationTranslationItSchema and footerTranslationItSchema', () => {
    expect(navigationTranslationItSchema.safeParse({ href: '/hacked' }).success).toBe(false);
    expect(footerTranslationItSchema.safeParse({ unknownField: 'x' }).success).toBe(false);
  });

  it('syncMenuItalianTranslation translates on initial save, preserves manual IT on targeted updates, skips unchanged saves, and handles DeepL failures', async () => {
    const { prisma } = await import('../src/lib/prisma.js');
    const { TranslationService } = await import('../src/services/translation.service.js');

    let menuRow = {
      id: 'menu-auto-1',
      name: 'Men',
      payload: {
        name: 'Men',
        href: '/men',
        bottomCta: { enabled: true, label: 'Shop Men', url: '/men' },
        footerIdentity: { brand: 'AuraAdorn', departmentLabel: 'Men' },
      },
      sections: [
        {
          id: 'sec-1',
          title: 'Outerwear & Apparel',
          items: [{ id: 'item-1', label: 'Biker Jackets' }],
        },
      ],
      features: [
        {
          id: 'feat-1',
          title: 'Milanese Craft',
          description: 'Full-grain nappa.',
          ctaText: 'Explore',
        },
      ],
    };

    const origFindMenu = prisma.navigationMenu.findUnique;
    const origUpdateMenu = prisma.navigationMenu.update;
    const origGenerate = TranslationService.generateItalianPreview;

    prisma.navigationMenu.findUnique = async () => menuRow;
    prisma.navigationMenu.update = async ({ data }) => {
      menuRow = { ...menuRow, payload: data.payload };
      return menuRow;
    };

    let deepLCalls = 0;
    TranslationService.generateItalianPreview = async ({ fields }) => {
      deepLCalls++;
      return {
        resourceType: 'navigation',
        sourceLang: 'en',
        targetLang: 'it',
        provider: 'deepl',
        sourceHash: 'h',
        translatedFields: {
          ...(fields.name ? { name: `${fields.name} [IT]` } : {}),
          ...(fields.ctaLabel ? { ctaLabel: `${fields.ctaLabel} [IT]` } : {}),
          ...(fields.departmentLabel ? { departmentLabel: `${fields.departmentLabel} [IT]` } : {}),
          ...(Array.isArray(fields.groups)
            ? {
                groups: fields.groups.map((g) => ({
                  id: g.id,
                  ...(g.title ? { title: `${g.title} [IT]` } : {}),
                  items: (g.items || []).map((it) => ({ id: it.id, label: `${it.label} [IT]` })),
                })),
              }
            : {}),
          ...(fields.featured
            ? {
                featured: {
                  ...(fields.featured.title ? { title: `${fields.featured.title} [IT]` } : {}),
                  ...(fields.featured.description
                    ? { description: `${fields.featured.description} [IT]` }
                    : {}),
                  ...(fields.featured.ctaText
                    ? { ctaText: `${fields.featured.ctaText} [IT]` }
                    : {}),
                },
              }
            : {}),
        },
      };
    };

    try {
      // 1. Initial sync -> translates all fields
      const first = await TranslationService.syncMenuItalianTranslation('menu-auto-1', {
        changedHints: 'all',
      });
      expect(first.synced).toBe(true);
      expect(deepLCalls).toBe(1);
      expect(menuRow.payload.translations_it.name).toBe('Men [IT]');
      expect(menuRow.payload.translations_it.groups['sec-1'].title).toBe('Outerwear & Apparel [IT]');
      expect(menuRow.payload.translations_it.groups['sec-1'].items['item-1']).toBe('Biker Jackets [IT]');
      expect(menuRow.payload.translations_it.featured.title).toBe('Milanese Craft [IT]');
      expect(menuRow.payload.href).toBe('/men'); // URL untouched

      // 2. Unchanged repeat save -> skips DeepL
      const repeat = await TranslationService.syncMenuItalianTranslation('menu-auto-1');
      expect(repeat.skipped).toBe(true);
      expect(deepLCalls).toBe(1);

      // 3. Targeted item update preserves manual group title & menu name
      menuRow.payload.translations_it.name = 'Uomo Manuale';
      menuRow.payload.translations_it.groups['sec-1'].title = 'Capispalla Manuale';
      menuRow.sections[0].items[0].label = 'Bomber Jackets';
      const itemUpdate = await TranslationService.syncMenuItalianTranslation('menu-auto-1', {
        changedHints: { itemIds: ['item-1'] },
      });
      expect(itemUpdate.synced).toBe(true);
      expect(deepLCalls).toBe(2);
      expect(menuRow.payload.translations_it.name).toBe('Uomo Manuale');
      expect(menuRow.payload.translations_it.groups['sec-1'].title).toBe('Capispalla Manuale');
      expect(menuRow.payload.translations_it.groups['sec-1'].items['item-1']).toBe('Bomber Jackets [IT]');

      // 4. DeepL failure does not throw or wipe existing translations
      menuRow.sections[0].items[0].label = 'Trench Coats';
      TranslationService.generateItalianPreview = async () => {
        throw new Error('DeepL 503');
      };
      const failRes = await TranslationService.syncMenuItalianTranslation('menu-auto-1', {
        changedHints: { itemIds: ['item-1'] },
      });
      expect(failRes.failed).toBe(true);
      expect(failRes.error).toMatch(/DeepL 503/);
      expect(menuRow.payload.translations_it.groups['sec-1'].items['item-1']).toBe('Bomber Jackets [IT]');
    } finally {
      prisma.navigationMenu.findUnique = origFindMenu;
      prisma.navigationMenu.update = origUpdateMenu;
      TranslationService.generateItalianPreview = origGenerate;
    }
  });

  it('syncFooterItalianTranslation translates brand & infoLinks, preserves unchanged manual IT, skips unchanged saves, and isolates failures', async () => {
    const { prisma } = await import('../src/lib/prisma.js');
    const { TranslationService } = await import('../src/services/translation.service.js');

    let settingRow = {
      id: 'site-1',
      footer: {
        brandDescription: 'Italian leather craftsmanship since 2024.',
        copyrightText: '© 2026 AuraAdorn',
        columns: [
          {
            title: 'Information',
            links: [{ label: 'Shipping & Returns', href: '/client-care#shipping' }],
          },
        ],
      },
    };

    const origFindSite = prisma.siteSetting.findFirst;
    const origUpdateSite = prisma.siteSetting.update;
    const origGenerate = TranslationService.generateItalianPreview;

    prisma.siteSetting.findFirst = async () => settingRow;
    prisma.siteSetting.update = async ({ data }) => {
      settingRow = { ...settingRow, footer: data.footer };
      return settingRow;
    };

    let deepLCalls = 0;
    TranslationService.generateItalianPreview = async ({ fields }) => {
      deepLCalls++;
      return {
        resourceType: 'footer',
        sourceLang: 'en',
        targetLang: 'it',
        provider: 'deepl',
        sourceHash: 'hf',
        translatedFields: {
          ...(fields.brandDescription ? { brandDescription: `${fields.brandDescription} [IT]` } : {}),
          ...(fields.copyrightText ? { copyrightText: `${fields.copyrightText} [IT]` } : {}),
          ...(Array.isArray(fields.infoLinks)
            ? {
                infoLinks: fields.infoLinks.map((l) => ({ key: l.key, label: `${l.label} [IT]` })),
              }
            : {}),
        },
      };
    };

    try {
      const first = await TranslationService.syncFooterItalianTranslation();
      expect(first.synced).toBe(true);
      expect(deepLCalls).toBe(1);
      expect(settingRow.footer.translations_it.brandDescription).toBe(
        'Italian leather craftsmanship since 2024. [IT]'
      );
      expect(settingRow.footer.translations_it.infoLinks['/client-care#shipping']).toBe(
        'Shipping & Returns [IT]'
      );

      // Unchanged -> skipped
      const skip = await TranslationService.syncFooterItalianTranslation({ changedFields: [] });
      expect(skip.skipped).toBe(true);
      expect(deepLCalls).toBe(1);

      // Change only brandDescription -> preserves manual infoLink translation
      settingRow.footer.translations_it.infoLinks['/client-care#shipping'] = 'Spedizioni Manuale';
      settingRow.footer.brandDescription = 'Milanese leather atelier.';
      const partial = await TranslationService.syncFooterItalianTranslation({
        changedFields: ['brandDescription'],
      });
      expect(partial.synced).toBe(true);
      expect(deepLCalls).toBe(2);
      expect(settingRow.footer.translations_it.brandDescription).toBe('Milanese leather atelier. [IT]');
      expect(settingRow.footer.translations_it.infoLinks['/client-care#shipping']).toBe(
        'Spedizioni Manuale'
      );

      // Failure -> returns failed without throwing
      settingRow.footer.brandDescription = 'Updated atelier.';
      TranslationService.generateItalianPreview = async () => {
        throw new Error('DeepL timeout');
      };
      const fail = await TranslationService.syncFooterItalianTranslation({
        changedFields: ['brandDescription'],
      });
      expect(fail.failed).toBe(true);
      expect(fail.error).toMatch(/DeepL timeout/);
    } finally {
      prisma.siteSetting.findFirst = origFindSite;
      prisma.siteSetting.update = origUpdateSite;
      TranslationService.generateItalianPreview = origGenerate;
    }
  });
});
