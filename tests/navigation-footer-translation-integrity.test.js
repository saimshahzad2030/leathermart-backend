import { describe, it, expect, vi, beforeEach } from 'vitest';
import { prisma } from '../src/lib/prisma.js';
import { TranslationService } from '../src/services/translation.service.js';
import { SettingsService } from '../src/services/settings.service.js';

describe('Navigation & Footer Translation Integrity Audit Fixes', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('saveNavigationTranslationIt computes it_source_hash across nested groups, items, and features', async () => {
    const baseMenu = {
      id: 'menu-1',
      name: 'MEN',
      payload: {
        name: 'MEN',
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
          title: 'Heritage Biker',
          description: 'Handcrafted',
          ctaText: 'Explore',
        },
      ],
    };

    const editedItemMenu = JSON.parse(JSON.stringify(baseMenu));
    editedItemMenu.sections[0].items[0].label = 'Moto Jackets';

    vi.spyOn(prisma.navigationMenu, 'findUnique')
      .mockResolvedValueOnce(baseMenu)
      .mockResolvedValueOnce(editedItemMenu);

    const updateSpy = vi.spyOn(prisma.navigationMenu, 'update').mockImplementation(async ({ data }) => ({
      id: 'menu-1',
      menuKey: 'men',
      payload: data.payload,
      updatedAt: new Date(),
    }));

    const first = await TranslationService.saveNavigationTranslationIt('menu-1', { name: 'UOMO' });
    const second = await TranslationService.saveNavigationTranslationIt('menu-1', { name: 'UOMO' });

    expect(updateSpy).toHaveBeenCalledTimes(2);
    expect(first.it_source_hash).toBeTruthy();
    expect(second.it_source_hash).toBeTruthy();
    expect(first.it_source_hash).not.toBe(second.it_source_hash);
  });

  it('saveFooterTranslationIt computes it_source_hash including Information link labels', async () => {
    const baseSetting = {
      id: 'site-1',
      footer: {
        brandDescription: 'Handcrafted leather',
        copyrightText: '© 2026 AuraAdorn',
        columns: [
          {
            title: 'Information',
            links: [{ label: 'Client Care', href: '/client-care' }],
          },
        ],
      },
    };
    const editedSetting = JSON.parse(JSON.stringify(baseSetting));
    editedSetting.footer.columns[0].links[0].label = 'Customer Care';

    vi.spyOn(prisma.siteSetting, 'findFirst')
      .mockResolvedValueOnce(baseSetting)
      .mockResolvedValueOnce(editedSetting);

    vi.spyOn(prisma.siteSetting, 'update').mockImplementation(async ({ data }) => ({
      id: 'site-1',
      footer: data.footer,
      updatedAt: new Date(),
    }));

    const first = await TranslationService.saveFooterTranslationIt({ brandDescription: 'Pelle' });
    const second = await TranslationService.saveFooterTranslationIt({ brandDescription: 'Pelle' });

    expect(first.it_source_hash).not.toBe(second.it_source_hash);
  });

  it('SettingsService.getFooterSettings resolves Italian translations with English fallback and preserves hrefs/socialLinks', async () => {
    vi.spyOn(SettingsService, 'getSettings').mockResolvedValue({
      footer: {
        brandDescription: 'English brand description',
        copyrightText: '© 2026 AuraAdorn EN',
        socialLinks: { instagram: 'https://instagram.com/auraadorn' },
        columns: [
          {
            title: 'Information',
            links: [
              { label: 'Client Care', href: '/client-care' },
              { label: 'Untranslated Link', href: '/untranslated' },
            ],
          },
        ],
        translations_it: {
          brandDescription: 'Descrizione del marchio in italiano',
          infoHeading: 'Informazioni',
          infoLinks: {
            '/client-care': 'Assistenza Clienti',
          },
        },
      },
    });

    const itFooter = await SettingsService.getFooterSettings('it');
    expect(itFooter.brandDescription).toBe('Descrizione del marchio in italiano');
    expect(itFooter.copyrightText).toBe('© 2026 AuraAdorn EN'); // English fallback when untranslated
    expect(itFooter.socialLinks).toEqual({ instagram: 'https://instagram.com/auraadorn' });
    expect(itFooter.columns[0].title).toBe('Informazioni');
    expect(itFooter.columns[0].links[0]).toEqual({ label: 'Assistenza Clienti', href: '/client-care' });
    expect(itFooter.columns[0].links[1]).toEqual({ label: 'Untranslated Link', href: '/untranslated' });

    const enFooter = await SettingsService.getFooterSettings('en');
    expect(enFooter.brandDescription).toBe('English brand description');
    expect(enFooter.columns[0].title).toBe('Information');
  });

  it('TranslationService.generateItalianPreview batches entire navigation menu in 1 provider call and matches saveNavigationTranslationIt sourceHash', async () => {
    const providerCalls = [];
    const mockProvider = {
      translateTexts: async (texts) => {
        providerCalls.push(texts);
        return texts.map((t) => `${t} [IT]`);
      },
    };

    const preview = await TranslationService.generateItalianPreview(
      {
        resourceType: 'navigation',
        fields: {
          name: 'MEN',
          ctaText: 'Shop Men',
          departmentLabel: 'Men',
          groups: [
            {
              id: 'sec-1',
              title: 'Outerwear & Apparel',
              items: [
                { id: 'item-1', label: 'Biker Jackets', url: '/men/biker' },
                { id: 'item-2', label: 'Bomber Jackets', url: '/men/bomber' },
              ],
            },
          ],
          featured: {
            title: 'Heritage Biker',
            description: 'Handcrafted',
            ctaText: 'Explore',
          },
        },
      },
      mockProvider
    );

    // 1 single provider call for all 9 strings (no URLs!)
    expect(providerCalls).toHaveLength(1);
    expect(providerCalls[0]).toEqual([
      'MEN',
      'Shop Men',
      'Men',
      'Outerwear & Apparel',
      'Biker Jackets',
      'Bomber Jackets',
      'Heritage Biker',
      'Handcrafted',
      'Explore',
    ]);
    expect(preview.translatedFields.name).toBe('MEN [IT]');
    expect(preview.translatedFields.groups[0].title).toBe('Outerwear & Apparel [IT]');
    expect(preview.translatedFields.groups[0].items[0]).toEqual({
      id: 'item-1',
      label: 'Biker Jackets [IT]',
    });
    expect(preview.translatedFields.featured).toEqual({
      title: 'Heritage Biker [IT]',
      description: 'Handcrafted [IT]',
      ctaText: 'Explore [IT]',
    });

    // sourceHash matches saveNavigationTranslationIt's it_source_hash identically!
    vi.spyOn(prisma.navigationMenu, 'findUnique').mockResolvedValueOnce({
      id: 'menu-1',
      name: 'MEN',
      payload: {
        name: 'MEN',
        bottomCta: { enabled: true, label: 'Shop Men', url: '/men' },
        footerIdentity: { brand: 'AuraAdorn', departmentLabel: 'Men' },
      },
      sections: [
        {
          id: 'sec-1',
          title: 'Outerwear & Apparel',
          items: [
            { id: 'item-1', label: 'Biker Jackets' },
            { id: 'item-2', label: 'Bomber Jackets' },
          ],
        },
      ],
      features: [
        {
          id: 'feat-1',
          title: 'Heritage Biker',
          description: 'Handcrafted',
          ctaText: 'Explore',
        },
      ],
    });
    vi.spyOn(prisma.navigationMenu, 'update').mockImplementationOnce(async ({ data }) => ({
      id: 'menu-1',
      menuKey: 'men',
      payload: data.payload,
      updatedAt: new Date(),
    }));

    const saved = await TranslationService.saveNavigationTranslationIt('menu-1', { name: 'UOMO' });
    expect(preview.sourceHash).toBe(saved.it_source_hash);
  });

  it('TranslationService.generateItalianPreview batches footer + infoLinks in 1 provider call and matches saveFooterTranslationIt sourceHash', async () => {
    const providerCalls = [];
    const mockProvider = {
      translateTexts: async (texts) => {
        providerCalls.push(texts);
        return texts.map((t) => `${t} [IT]`);
      },
    };

    const preview = await TranslationService.generateItalianPreview(
      {
        resourceType: 'footer',
        fields: {
          brandDescription: 'Handcrafted leather',
          copyrightText: '© 2026 AuraAdorn',
          infoLinks: [{ key: '/client-care', label: 'Client Care' }],
        },
      },
      mockProvider
    );

    expect(providerCalls).toHaveLength(1);
    expect(preview.translatedFields.brandDescription).toBe('Handcrafted leather [IT]');
    expect(preview.translatedFields.infoLinks).toEqual([
      { key: '/client-care', label: 'Client Care [IT]' },
    ]);

    vi.spyOn(prisma.siteSetting, 'findFirst').mockResolvedValueOnce({
      id: 'site-1',
      footer: {
        brandDescription: 'Handcrafted leather',
        copyrightText: '© 2026 AuraAdorn',
        columns: [
          { title: 'Information', links: [{ label: 'Client Care', href: '/client-care' }] },
        ],
      },
    });
    vi.spyOn(prisma.siteSetting, 'update').mockImplementationOnce(async ({ data }) => ({
      id: 'site-1',
      footer: data.footer,
      updatedAt: new Date(),
    }));

    const saved = await TranslationService.saveFooterTranslationIt({ brandDescription: 'Pelle' });
    expect(preview.sourceHash).toBe(saved.it_source_hash);
  });
});
